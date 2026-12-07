import { useEffect, useRef, useState } from "react"
import {
    captureErrorMessage,
    requestDisplayCapture,
    stopDisplayCapture,
} from '../../lib/displayCapture'

type Phase = 'idle' | 'choosing' | 'previewing'

export function CapturePreview({ onPhaseChange }: { onPhaseChange?: (phase: Phase) => void }) {
    const [phase, setPhase] = useState<Phase>('idle')
    const [error, setError] = useState<string | null>(null)
    const videoRef = useRef<HTMLVideoElement | null>(null)
    const streamRef = useRef<MediaStream | null>(null)
    const requestVersionRef = useRef(0)

    useEffect(() => {
        onPhaseChange?.(phase)
        return () => onPhaseChange?.('idle')
    }, [phase, onPhaseChange])

    useEffect(()=>{
        const video = videoRef.current
        return () => {
            requestVersionRef.current += 1
            stopDisplayCapture(streamRef.current)
            streamRef.current = null
            if (video) video.srcObject = null
        }
    }, [])

    function stopPreview() {
        requestVersionRef.current +=1
        const stream = streamRef.current
        streamRef.current = null
        stopDisplayCapture(stream)
        if (videoRef.current) videoRef.current.srcObject = null
        setPhase('idle')
    }

    async function startPreview() {
        if (phase !== 'idle') return
        const version = ++requestVersionRef.current
        setError(null)
        setPhase('choosing')

        try {
            const stream = await requestDisplayCapture()
            if (version !== requestVersionRef.current) {
                stopDisplayCapture(stream)
                return
            }

            const video = videoRef.current
            if (!video) {
                stopDisplayCapture(stream)
                throw new Error('The preview is unavailable. Please try again.')
            }

            streamRef.current = stream
            video.srcObject = stream
            stream.getVideoTracks()[0].addEventListener('ended', () => {
                if (streamRef.current === stream) stopPreview()
            }, { once: true})
            setPhase('previewing')
        } catch (cause) {
            if (version !== requestVersionRef.current) return
            setError(captureErrorMessage(cause))
            setPhase('idle')
        }
    }
    return (
        <section className="preview-panel" aria-labelledby="capture-heading">
            <div className="preview-heading"><h2 id="capture-heading">Screen preview</h2><span className="preview-label">Preview only</span></div>
            <p className="muted">Choose a screen, window or tab to preview.</p>
            <div className="actions">
                <button type="button" onClick={startPreview} disabled={phase !== 'idle'}>
                    {phase === 'choosing' ? 'Choose a source in the browser' : 'Choose a screen'}
                </button>
                <button type="button" className="secondary" onClick={stopPreview} disabled={phase !== 'previewing'}>
                    Stop preview
                </button>
            </div>
            <p className="preview-status" role="status">{phase === 'idle' ? 'No screen selected' : phase === 'choosing' ? 'Waiting for your screen selection…' : 'Preview is live'}</p>
            {error && <p role="alert">{error}</p>}
            <div className="preview-stage">
                <video ref={videoRef} autoPlay muted playsInline aria-label="Selected screen preview" />
                {phase !== 'previewing' && <div className="preview-placeholder" aria-hidden="true"><svg viewBox="0 0 40 40" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="5" y="6" width="30" height="22" rx="3" /><path d="M13 35h14M20 28v7" /></svg><span>Your screen preview will appear here</span></div>}
            </div>
            <p className="preview-footnote">Screen previews stay on this device. No recording is saved or exported.</p>
        </section>
    )
}

