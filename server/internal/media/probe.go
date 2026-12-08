package media

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

var ErrInvalidMedia = errors.New("media metadata is invalid")

func IsInvalidMedia(err error) bool { return errors.Is(err, ErrInvalidMedia) }

type Probe struct {
	Executable string
	Timeout    time.Duration
}

type limitedOutput struct {
	bytes.Buffer
	limit    int
	exceeded bool
}

func (b *limitedOutput) Write(p []byte) (int, error) {
	n := min(len(p), b.limit-b.Len())
	if n > 0 {
		_, _ = b.Buffer.Write(p[:n])
	}
	if n < len(p) {
		b.exceeded = true
		return n, errors.New("probe output exceeds limit")
	}
	return n, nil
}

func (p Probe) CheckBinary(ctx context.Context) error {
	if !filepath.IsAbs(p.Executable) {
		return errors.New("ffprobe requires an absolute controlled executable")
	}
	info, err := os.Lstat(p.Executable)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0022 != 0 || info.Mode().Perm()&0111 == 0 {
		return errors.New("configured ffprobe executable is unavailable or unsafe")
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	command := exec.CommandContext(ctx, p.Executable, "-version")
	command.Env = []string{"LANG=C", "LC_ALL=C", "AV_LOG_FORCE_NOCOLOR=1"}
	output, diagnostic := &limitedOutput{limit: 16 << 10}, &limitedOutput{limit: 16 << 10}
	command.Stdout = output
	command.Stderr = diagnostic
	command.WaitDelay = time.Second
	if err := command.Run(); err != nil || !strings.HasPrefix(output.String(), "ffprobe version ") {
		return errors.New("native ffprobe startup check failed")
	}
	return nil
}

type probeResult struct {
	Streams []struct {
		CodecType   string `json:"codec_type"`
		CodecName   string `json:"codec_name"`
		Width       int32  `json:"width"`
		Height      int32  `json:"height"`
		Disposition struct {
			AttachedPic int `json:"attached_pic"`
		} `json:"disposition"`
	} `json:"streams"`
	Format struct {
		Name     string `json:"format_name"`
		Duration string `json:"duration"`
		Tags     struct {
			MajorBrand string `json:"major_brand"`
		} `json:"tags"`
	} `json:"format"`
}

// Check inspects container/stream metadata, not every decoded frame.
func (p Probe) Check(ctx context.Context, storage *Storage, object Object, contentType string, manifest Manifest) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	input, err := storage.Open(object)
	if err != nil {
		return err
	}
	var signature [512]byte
	n, err := input.Read(signature[:])
	_ = input.Close()
	if err != nil && !errors.Is(err, io.EOF) {
		return err
	}
	if (contentType != "video/mp4" && contentType != "video/webm") || http.DetectContentType(signature[:n]) != contentType {
		return ErrInvalidMedia
	}
	directory, cleanup, err := storage.ProbeDirectory(ctx, object)
	if err != nil {
		return err
	}
	defer cleanup()
	timeout := p.Timeout
	if timeout < time.Second || timeout > time.Minute {
		return errors.New("invalid probe timeout")
	}
	probeCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	// Fixed arguments, a server-created local hard link, no shell/URL/user flags.
	command := exec.CommandContext(probeCtx, p.Executable,
		"-v", "error", "-max_alloc", "67108864", "-probesize", "1048576", "-analyzeduration", "5000000",
		"-protocol_whitelist", "file", "-format_whitelist", "mov,matroska,webm",
		"-enable_drefs", "0", "-use_absolute_path", "0",
		"-show_entries", "format=format_name,duration:format_tags=major_brand:stream=codec_type,codec_name,width,height:stream_disposition=attached_pic",
		"-of", "json", "-i", "input.media")
	command.Dir = directory
	command.Env = []string{"LANG=C", "LC_ALL=C", "AV_LOG_FORCE_NOCOLOR=1"}
	command.WaitDelay = time.Second
	output, diagnostic := &limitedOutput{limit: 64 << 10}, &limitedOutput{limit: 16 << 10}
	command.Stdout = output
	command.Stderr = diagnostic
	err = command.Run()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if probeCtx.Err() != nil {
		return errors.New("media probe deadline exceeded")
	}
	if output.exceeded || diagnostic.exceeded {
		return ErrInvalidMedia
	}
	if err != nil {
		var exited *exec.ExitError
		if errors.As(err, &exited) {
			return ErrInvalidMedia
		}
		return errors.New("native media probe could not start")
	}
	var result probeResult
	if json.Unmarshal(output.Bytes(), &result) != nil || len(result.Streams) != 1 {
		return ErrInvalidMedia
	}
	stream := result.Streams[0]
	if stream.CodecType != "video" || stream.Disposition.AttachedPic != 0 || stream.Width != manifest.Width || stream.Height != manifest.Height || stream.Width < 1 || stream.Height < 1 || stream.Width > 7680 || stream.Height > 4320 || int64(stream.Width)*int64(stream.Height) > 33177600 {
		return ErrInvalidMedia
	}
	switch contentType {
	case "video/mp4":
		brand := strings.TrimSpace(result.Format.Tags.MajorBrand)
		allowed := false
		for _, b := range []string{"isom", "iso2", "iso3", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "dash"} {
			if brand == b {
				allowed = true
			}
		}
		if !strings.Contains(result.Format.Name, "mp4") || stream.CodecName != "h264" || !allowed {
			return ErrInvalidMedia
		}
	case "video/webm":
		if !strings.Contains(result.Format.Name, "webm") || stream.CodecName != "vp8" && stream.CodecName != "vp9" {
			return ErrInvalidMedia
		}
	default:
		return ErrInvalidMedia
	}
	seconds, err := strconv.ParseFloat(result.Format.Duration, 64)
	if err != nil || math.IsNaN(seconds) || math.IsInf(seconds, 0) || seconds <= 0 || seconds > 86400 || manifest.DurationMS <= 0 || manifest.DurationMS > 86400000 {
		return ErrInvalidMedia
	}
	if math.Abs(seconds*1000-float64(manifest.DurationMS)) > math.Max(100, float64(manifest.DurationMS)*.02) {
		return ErrInvalidMedia
	}
	return nil
}
