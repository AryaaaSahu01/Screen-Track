import { useEffect, useRef, useState } from "react"
import {
    captureErrorMessage,
    requestDisplayCapture,
    stopDisplayCapture,
} from '../../lib/displayCapture'

type Phase = 'idle' | 'choosing' | 'previewing'

export function CapturePreview({ onPhaseChange, recordingStream }: { onPhaseChange?: (phase: Phase) => void; recordingStream?: MediaStream | null }) {
    const [phase, setPhase] = useState<Phase>('idle')
    const [error, setError] = useState<string | null>(null)
    const [ownStream, setOwnStream] = useState<MediaStream | null>(null)
    const visiblePhase: Phase = recordingStream ? 'previewing' : phase === 'previewing' && !ownStream?.active ? 'idle' : phase
    const videoRef = useRef<HTMLVideoElement | null>(null)
    const streamRef = useRef<MediaStream | null>(null)
    const requestVersionRef = useRef(0)

    useEffect(() => {
        onPhaseChange?.(visiblePhase)
        return () => onPhaseChange?.('idle')
    }, [visiblePhase, onPhaseChange])

    useEffect(() => {
        const video = videoRef.current
        if (!video || !recordingStream) return
        // Recording stream belongs to the engine. Detaching this preview never stops it.
        stopDisplayCapture(streamRef.current)
        streamRef.current = null
        requestVersionRef.current += 1
        video.srcObject = recordingStream
        return () => { if (video.srcObject === recordingStream) video.srcObject = null }
    }, [recordingStream])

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
        setOwnStream(null)
    }

    async function startPreview() {
        if (visiblePhase !== 'idle') return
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
            setOwnStream(stream)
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
                <button type="button" onClick={startPreview} disabled={!!recordingStream || visiblePhase !== 'idle'}>
                    {visiblePhase === 'choosing' ? 'Choose a source in the browser' : 'Choose a screen'}
                </button>
                <button type="button" className="secondary" onClick={stopPreview} disabled={!!recordingStream || visiblePhase !== 'previewing'}>
                    Stop preview
                </button>
            </div>
            <p className="preview-status" role="status">{recordingStream ? 'Recording source preview' : visiblePhase === 'idle' ? 'No screen selected' : visiblePhase === 'choosing' ? 'Waiting for your screen selection…' : 'Preview is live'}</p>
            {error && <p role="alert">{error}</p>}
            <div className="preview-stage">
                <video ref={videoRef} autoPlay muted playsInline aria-label="Selected screen preview" />
                {!recordingStream && visiblePhase !== 'previewing' && <div className="preview-placeholder" aria-hidden="true"><svg viewBox="0 0 40 40" width="40" height="40" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="5" y="6" width="30" height="22" rx="3" /><path d="M13 35h14M20 28v7" /></svg><span>Your screen preview will appear here</span></div>}
            </div>
            <p className="preview-footnote">This is a preview. Use Start recording to save encrypted samples locally.</p>
        </section>
    )
}

