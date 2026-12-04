import { useCallback, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { PeerConnection } from 'nitro-ui-webrtc'
import { ActionButton } from '../components/ActionButton'
import { MetricTile, ScreenHeader, SectionCard, THEME } from '../components/DesignSystem'

const PAYLOAD_PRESETS = [
  { label: '256 KB', chunks: 16 },
  { label: '1 MB', chunks: 64 },
  { label: '4 MB', chunks: 256 },
] as const

interface BenchmarkSummary {
  sizeLabel: string
  mbPerSec: number
  endToEndMs: number
  enqueueMs: number
  integrityPass: boolean
  textEcho: string
}

export function DataChannelLabScreen({ embedded = false }: { embedded?: boolean }) {
  const insets = useSafeAreaInsets()
  const [selectedPresetIdx, setSelectedPresetIdx] = useState(1)
  const [running, setRunning] = useState(false)
  const [summary, setSummary] = useState<BenchmarkSummary | undefined>(undefined)
  const [results, setResults] = useState<string[]>([
    'Choose a payload size and run the zero-copy SCTP ArrayBuffer benchmark.',
  ])

  const preset = PAYLOAD_PRESETS[selectedPresetIdx]

  const appendLog = useCallback((line: string) => {
    setResults((prev) => [...prev, line])
  }, [])

  const runBenchmark = useCallback(async () => {
    if (running) return
    setRunning(true)
    setResults([`Starting ${preset.label} zero-copy SCTP DataChannel benchmark (no Base64)…`])

    const pc1 = new PeerConnection({})
    const pc2 = new PeerConnection({})

    try {
      pc1.addOnIceCandidateListener((c) => {
        if (c !== undefined) pc2.addIceCandidate(c).catch(() => {})
      })
      pc2.addOnIceCandidateListener((c) => {
        if (c !== undefined) pc1.addIceCandidate(c).catch(() => {})
      })

      const totalChunks = preset.chunks
      const chunkBytes = 16 * 1024
      let receivedBytes = 0
      let receivedText = ''
      let checksumOk = true

      const done = new Promise<number>((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('Benchmark timed out after 15s')), 15000)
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
      appendLog(`SCTP channel open — streaming ${totalChunks} × 16 KB raw ArrayBuffers…`)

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
      const mbPerSec = (receivedBytes / (1024 * 1024)) / Math.max(0.001, elapsedMs / 1000)

      setSummary({
        sizeLabel: preset.label,
        mbPerSec,
        endToEndMs: elapsedMs,
        enqueueMs: sendMs,
        integrityPass: checksumOk,
        textEcho: receivedText,
      })

      appendLog(`Text echo: "${receivedText}"`)
      appendLog(`Transferred: ${(receivedBytes / (1024 * 1024)).toFixed(2)} MB | Integrity: ${checksumOk ? 'PASS' : 'FAIL'}`)
      appendLog(`End-to-end: ${elapsedMs.toFixed(1)} ms | JS Enqueue: ${sendMs.toFixed(1)} ms → ${mbPerSec.toFixed(2)} MB/s`)
    } catch (err) {
      appendLog(`Error: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      pc1.close()
      pc2.close()
      setRunning(false)
    }
  }, [running, preset, appendLog])

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }}>
      <ScrollViewContent
        layout={{
          paddingTop: embedded ? 6 : insets.top + 12,
          paddingBottom: insets.bottom + 36,
          paddingHorizontal: 14,
          gap: 12,
        }}
      >
        <ScreenHeader
          title="DataChannel Lab"
          subtitle="Zero-copy ArrayBuffer over Chromium SCTP (zero Base64)"
          badge={summary ? (summary.integrityPass ? 'PASS' : 'FAIL') : 'SCTP'}
          badgeColor={summary ? (summary.integrityPass ? THEME.green : THEME.red) : THEME.cyan}
        />

        <SectionCard
          title="Payload Benchmark"
          subtitle="Includes full DTLS + ICE + SCTP handshake and per-chunk checksum verification"
        >
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            {PAYLOAD_PRESETS.map((p, idx) => (
              <ActionButton
                key={p.label}
                compact
                label={p.label}
                tone={selectedPresetIdx === idx ? 'primary' : 'neutral'}
                onPress={() => setSelectedPresetIdx(idx)}
              />
            ))}
          </View>
          <ActionButton
            label={running ? `Streaming ${preset.label}…` : `Run ${preset.label} Binary Benchmark`}
            tone="primary"
            onPress={() => {
              runBenchmark().catch(() => {})
            }}
          />
        </SectionCard>

        {summary !== undefined ? (
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile
              label="THROUGHPUT"
              value={`${summary.mbPerSec.toFixed(2)} MB/s`}
              accent={THEME.green}
            />
            <MetricTile
              label="END-TO-END"
              value={`${summary.endToEndMs.toFixed(0)} ms`}
              accent={THEME.cyan}
            />
            <MetricTile
              label="ENQUEUE"
              value={`${summary.enqueueMs.toFixed(1)} ms`}
            />
            <MetricTile
              label="CHECKSUM"
              value={summary.integrityPass ? 'PASS' : 'FAIL'}
              accent={summary.integrityPass ? THEME.green : THEME.red}
            />
          </View>
        ) : null}

        <SectionCard title="Benchmark Log">
          {results.map((line, index) => (
            <Text key={index} fontSize={12} color={THEME.textSecondary}>
              {line}
            </Text>
          ))}
        </SectionCard>
      </ScrollViewContent>
    </ScrollView>
  )
}
