import { useCallback, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { PeerConnection } from 'nitro-ui-webrtc'
import { ActionButton } from '../components/ActionButton'
import {
  MetricTile,
  ScreenHeader,
  SectionCard,
  SegmentedControl,
  THEME,
  TYPE,
  withAlpha,
} from '../components/DesignSystem'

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

  const presetOptions = PAYLOAD_PRESETS.map((p, idx) => ({ value: `${idx}`, label: p.label }))

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }} showsVerticalScrollIndicator={false}>
      <ScrollViewContent
        layout={{
          paddingTop: embedded ? 10 : insets.top + 12,
          paddingBottom: insets.bottom + 36,
          paddingHorizontal: 16,
          gap: 14,
        }}
      >
        <ScreenHeader
          eyebrow="LABS"
          title="DataChannel"
          subtitle="Zero-copy ArrayBuffer over Chromium SCTP — no Base64"
          badge={summary ? (summary.integrityPass ? 'PASS' : 'FAIL') : 'SCTP'}
          badgeColor={summary ? (summary.integrityPass ? THEME.green : THEME.red) : THEME.cyan}
        />

        <SectionCard
          eyebrow="BENCHMARK"
          title="Binary payload throughput"
          subtitle="Includes the full DTLS + ICE + SCTP handshake and per-chunk checksums"
        >
          <SegmentedControl
            options={presetOptions}
            value={`${selectedPresetIdx}`}
            onChange={(v) => setSelectedPresetIdx(Number(v))}
            disabled={running}
          />
          <ActionButton
            label={running ? `Streaming ${preset.label}…` : `Run ${preset.label} Benchmark`}
            tone="primary"
            onPress={() => {
              runBenchmark().catch(() => {})
            }}
          />
        </SectionCard>

        {summary !== undefined ? (
          <View
            style={{ background: withAlpha(summary.integrityPass ? THEME.green : THEME.red, 0x40), cornerRadius: 22 }}
            layout={{ padding: 1 }}
          >
            <View style={{ background: THEME.surface, cornerRadius: 21 }} layout={{ padding: 16, gap: 12 }}>
              <View layout={{ gap: 2 }}>
                <Text fontSize={TYPE.micro} fontWeight="semibold" color={THEME.green}>
                  {`${summary.sizeLabel} · SCTP THROUGHPUT`}
                </Text>
                <Text fontSize={36} fontWeight="bold" color={THEME.textPrimary}>
                  {`${summary.mbPerSec.toFixed(2)} MB/s`}
                </Text>
                <Text fontSize={11} color={THEME.textSecondary}>
                  {`Text echo: "${summary.textEcho}"`}
                </Text>
              </View>
              <View layout={{ flexDirection: 'row', gap: 8 }}>
                <MetricTile label="END-TO-END" value={`${summary.endToEndMs.toFixed(0)} ms`} accent={THEME.cyan} />
                <MetricTile label="JS ENQUEUE" value={`${summary.enqueueMs.toFixed(1)} ms`} />
                <MetricTile
                  label="CHECKSUM"
                  value={summary.integrityPass ? 'PASS' : 'FAIL'}
                  accent={summary.integrityPass ? THEME.green : THEME.red}
                />
              </View>
            </View>
          </View>
        ) : null}

        <SectionCard eyebrow="LOG" title="Benchmark log">
          <View style={{ background: THEME.surfaceSunken, cornerRadius: 14 }} layout={{ padding: 12, gap: 6 }}>
            {results.map((line, index) => (
              <Text key={index} fontSize={11} fontWeight="medium" color={THEME.textSecondary} lineHeight={16}>
                {`›  ${line}`}
              </Text>
            ))}
          </View>
        </SectionCard>
      </ScrollViewContent>
    </ScrollView>
  )
}
