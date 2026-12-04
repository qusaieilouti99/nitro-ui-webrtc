import { useCallback, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { PeerConnection } from 'nitro-ui-webrtc'
import { ActionButton } from '../components/ActionButton'

export function DataChannelLabScreen() {
  const insets = useSafeAreaInsets()
  const [running, setRunning] = useState(false)
  const [results, setResults] = useState<string[]>([
    'Tap "Run 1 MB Binary Benchmark" to verify zero-copy ArrayBuffer SCTP transport.',
  ])

  const appendLog = useCallback((line: string) => {
    setResults((prev) => [...prev, line])
  }, [])

  const runBenchmark = useCallback(async () => {
    if (running) return
    setRunning(true)
    setResults(['Starting local SCTP DataChannel benchmark (no Base64)...'])

    const pc1 = new PeerConnection({})
    const pc2 = new PeerConnection({})

    try {
      pc1.addOnIceCandidateListener((c) => {
        if (c !== undefined) pc2.addIceCandidate(c).catch(() => {})
      })
      pc2.addOnIceCandidateListener((c) => {
        if (c !== undefined) pc1.addIceCandidate(c).catch(() => {})
      })

      const totalChunks = 64
      const chunkBytes = 16 * 1024 // 16 KB x 64 = 1 MB
      let receivedBytes = 0
      let receivedText = ''
      let checksumOk = true

      const done = new Promise<number>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Benchmark timed out after 10s')), 10000)
        const startedAt = performance.now()

        pc2.addOnDataChannelListener((remoteChannel) => {
          remoteChannel.addOnTextMessageListener((text) => {
            receivedText = text
          })
          remoteChannel.addOnBinaryMessageListener((data) => {
            const view = new Uint8Array(data)
            if (view.byteLength !== chunkBytes || view[0] !== (view[view.byteLength - 1] ^ 0x5a)) {
              checksumOk = false
            }
            receivedBytes += view.byteLength
            if (receivedBytes >= totalChunks * chunkBytes) {
              clearTimeout(timeout)
              resolve(performance.now() - startedAt)
            }
          })
        })
      })

      const senderChannel = pc1.createDataChannel('bench', { ordered: true })
      const opened = new Promise<void>((resolve) => {
        senderChannel.addOnStateChangeListener((state) => {
          if (state === 'open') resolve()
        })
      })

      const offer = await pc1.createOffer()
      await pc1.setLocalDescription(offer)
      await pc2.setRemoteDescription(offer)
      const answer = await pc2.createAnswer()
      await pc2.setLocalDescription(answer)
      await pc1.setRemoteDescription(answer)

      await opened
      appendLog('SCTP channel open — sending text handshake + 1.00 MB raw ArrayBuffers...')

      senderChannel.sendText('hello-nitro-ui-webrtc')
      const startSend = performance.now()
      for (let i = 0; i < totalChunks; i++) {
        const buf = new ArrayBuffer(chunkBytes)
        const bytes = new Uint8Array(buf)
        bytes[0] = i & 0xff
        bytes[chunkBytes - 1] = (i & 0xff) ^ 0x5a
        senderChannel.sendBinary(buf)
      }

      const elapsedMs = await done
      const sendMs = performance.now() - startSend
      const mbPerSec = (receivedBytes / (1024 * 1024)) / (elapsedMs / 1000)

      appendLog(`Text echo: "${receivedText}"`)
      appendLog(`Received: ${(receivedBytes / (1024 * 1024)).toFixed(2)} MB | Integrity: ${checksumOk ? 'PASS' : 'FAIL'}`)
      appendLog(`End-to-end: ${elapsedMs.toFixed(1)} ms (Enqueue: ${sendMs.toFixed(1)} ms) → ${mbPerSec.toFixed(2)} MB/s`)
    } catch (err) {
      appendLog(`Error: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      pc1.close()
      pc2.close()
      setRunning(false)
    }
  }, [running, appendLog])

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: 0x0b0b0fff }}>
      <ScrollViewContent
        layout={{
          paddingTop: insets.top + 16,
          paddingBottom: insets.bottom + 32,
          paddingHorizontal: 16,
          gap: 14,
        }}
      >
        <Text fontSize={24} color="white">
          Zero-Copy DataChannel Lab
        </Text>
        <Text fontSize={13} color={0x9e9ea7ff}>
          Streams native `ArrayBuffer` payloads directly through Nitro v1 into Chromium SCTP without Base64 encoding.
        </Text>

        <ActionButton
          label={running ? 'Running Benchmark...' : 'Run 1 MB Binary Benchmark'}
          tone="primary"
          onPress={() => {
            runBenchmark().catch(() => {})
          }}
        />

        <View style={{ background: 0x16161dff, cornerRadius: 16 }} layout={{ padding: 14, gap: 8 }}>
          {results.map((line, index) => (
            <Text key={index} fontSize={12} color={0xd4d4dfff}>
              {line}
            </Text>
          ))}
        </View>
      </ScrollViewContent>
    </ScrollView>
  )
}
