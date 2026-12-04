import { describe, expect, test } from 'bun:test'
import { CompatEventTarget } from '../src/web-compat/EventTarget'
import { MediaStream } from '../src/web-compat/MediaStream'
import { RTCIceCandidate } from '../src/web-compat/RTCIceCandidate'
import { RTCSessionDescription } from '../src/web-compat/RTCSessionDescription'

describe('nitro-ui-webrtc web-compat primitives', () => {
  test('CompatEventTarget dispatches and removes listeners deterministically', () => {
    const target = new CompatEventTarget()
    const seen: string[] = []
    const onPing = (event: { type: string }) => {
      seen.push(event.type)
    }

    target.addEventListener('ping', onPing)
    target.dispatchEvent({ type: 'ping' })
    target.removeEventListener('ping', onPing)
    target.dispatchEvent({ type: 'ping' })

    expect(seen).toEqual(['ping'])
  })

  test('RTCSessionDescription preserves type and SDP through toJSON()', () => {
    const desc = new RTCSessionDescription({ type: 'offer', sdp: 'v=0\r\n' })
    expect(desc.type).toBe('offer')
    expect(desc.sdp).toBe('v=0\r\n')
    expect(desc.toJSON()).toEqual({ type: 'offer', sdp: 'v=0\r\n' })
  })

  test('RTCIceCandidate normalizes missing fields to null and round-trips toJSON()', () => {
    const candidate = new RTCIceCandidate({ candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host' })
    expect(candidate.sdpMid).toBeNull()
    expect(candidate.sdpMLineIndex).toBeNull()
    expect(candidate.toJSON()).toEqual({
      candidate: 'candidate:1 1 udp 1 127.0.0.1 9 typ host',
      sdpMid: undefined,
      sdpMLineIndex: undefined,
    })
  })

  test('MediaStream manages track add/remove/filter cleanly', () => {
    const fakeVideo = { id: 'v1', kind: 'video', readyState: 'live' } as never
    const fakeAudio = { id: 'a1', kind: 'audio', readyState: 'ended' } as never
    const stream = new MediaStream([fakeVideo, fakeAudio], 'test-stream')

    expect(stream.id).toBe('test-stream')
    expect(stream.active).toBe(true)
    expect(stream.getVideoTracks().length).toBe(1)
    expect(stream.getAudioTracks().length).toBe(1)
    expect(stream.getTrackById('v1')).toBe(fakeVideo)

    stream.removeTrack(fakeVideo)
    expect(stream.active).toBe(false)
    expect(stream.getTracks().length).toBe(1)
  })
})
