import { useCallback, useEffect, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'
import { ScreenCapture, type ScreenCaptureStatus } from 'nitro-ui-webrtc-screen'
import { ActionButton } from '../components/ActionButton'
import { Card, Hairline, ListRow, StatCell, StatusPill, THEME } from '../components/DesignSystem'

interface AssertionRow {
  title: string
  detail: string
  passed: boolean
}

interface CryptoSuiteReport {
  throughputMbPerSec: number
  elapsedMs: number
  encryptedFrames: number
  keyRatchets: number
  assertions: AssertionRow[]
}

export function E2EEScreenLabScreen({ embedded = false }: { embedded?: boolean }) {
  const insets = useSafeAreaInsets()
  const [report, setReport] = useState<CryptoSuiteReport | undefined>(undefined)
  const [errorMsg, setErrorMsg] = useState<string | undefined>(undefined)
  const [screenStatus, setScreenStatus] = useState<ScreenCaptureStatus>(() =>
    ScreenCapture.getStatus()
  )

  useEffect(() => {
    const sub = ScreenCapture.addOnStatusChangeListener(setScreenStatus)
    return () => sub.remove()
  }, [])

  const runE2EESuite = useCallback(() => {
    setErrorMsg(undefined)
    try {
      const senderKeys = new KeyProvider({ ratchetSalt: 'nitro-ui-webrtc-demo', ratchetWindowSize: 8 })
      const receiverKeys = new KeyProvider({ ratchetSalt: 'nitro-ui-webrtc-demo', ratchetWindowSize: 8 })

      const initialKey = new ArrayBuffer(32)
      const keyBytes = new Uint8Array(initialKey)
      for (let i = 0; i < 32; i++) keyBytes[i] = (i * 17 + 5) & 0xff

      senderKeys.setKey('alice', initialKey, 0)
      receiverKeys.setKey('alice', initialKey, 0)

      const sender = new FrameCryptor('alice', senderKeys)
      const receiver = new FrameCryptor('alice', receiverKeys)

      const frameCount = 100
      const frameSize = 4096
      const sample = new ArrayBuffer(frameSize)
      const sampleBytes = new Uint8Array(sample)
      for (let i = 0; i < frameSize; i++) sampleBytes[i] = (i * 31) & 0xff

      let allMatch = true
      const t0 = performance.now()
      let lastCiphertext = new ArrayBuffer(0)
      for (let f = 1; f <= frameCount; f++) {
        const encrypted = sender.encryptFrame(sample, f)
        lastCiphertext = encrypted
        const decrypted = receiver.decryptFrame(encrypted)
        const decBytes = new Uint8Array(decrypted)
        if (
          decBytes.byteLength !== frameSize ||
          decBytes[0] !== sampleBytes[0] ||
          decBytes[frameSize - 1] !== sampleBytes[frameSize - 1]
        ) {
          allMatch = false
        }
      }
      const elapsedMs = performance.now() - t0
      const mbPerSec = ((frameCount * frameSize) / (1024 * 1024)) / Math.max(0.001, elapsedMs / 1000)

      const tampered = lastCiphertext.slice(0)
      const tamperedBytes = new Uint8Array(tampered)
      tamperedBytes[tamperedBytes.byteLength - 1] ^= 0x01
      let tamperRejected = false
      try {
        receiver.decryptFrame(tampered)
      } catch {
        tamperRejected = true
      }

      senderKeys.ratchetKey('alice', 0)
      senderKeys.ratchetKey('alice', 0)
      const postRatchetCipher = sender.encryptFrame(sample, 500)
      const postRatchetPlain = receiver.decryptFrame(postRatchetCipher)
      const rStats = receiver.getStats()
      const ratchetOk = new Uint8Array(postRatchetPlain).byteLength === frameSize && rStats.keyRatchets === 2

      const sStats = sender.getStats()
      setReport({
        throughputMbPerSec: mbPerSec,
        elapsedMs,
        encryptedFrames: sStats.encryptedFrames,
        keyRatchets: rStats.keyRatchets,
        assertions: [
          {
            title: '100 × 4 KB SFrame Round-Trip',
            detail: `${elapsedMs.toFixed(1)} ms (${mbPerSec.toFixed(2)} MB/s enc + dec)`,
            passed: allMatch,
          },
          {
            title: '1-Bit Ciphertext Tamper Rejection',
            detail: `GCM auth tag verified (${rStats.decryptionFailures} failure recorded)`,
            passed: tamperRejected,
          },
          {
            title: 'HKDF-SHA256 Auto-Ratchet (+2)',
            detail: `Receiver advanced key ring automatically`,
            passed: ratchetOk,
          },
        ],
      })
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const allPassed = report !== undefined && report.assertions.every((a) => a.passed)

  return (
    <ScrollView layout={{ flex: 1 }} style={{ background: THEME.bg }} showsVerticalScrollIndicator={false}>
      <ScrollViewContent
        layout={{
          paddingTop: embedded ? 8 : insets.top + 12,
          paddingBottom: insets.bottom + 32,
          paddingHorizontal: 16,
          gap: 16,
        }}
      >
        <View layout={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
          <View layout={{ flex: 1, gap: 2 }}>
            <Text fontSize={24} fontWeight="bold" color={THEME.ink}>
              E2EE & Screen
            </Text>
            <Text fontSize={13} color={THEME.inkSecondary}>
              Shared C++20 SFrame · ReplayKit / MediaProjection
            </Text>
          </View>
          <StatusPill
            label={report ? (allPassed ? 'All Pass' : 'Check') : 'C++20'}
            dotColor={report ? (allPassed ? THEME.greenBright : THEME.red) : THEME.nitro}
          />
        </View>

        <Card title="SFrame AES-256-GCM Suite" trailing="Shared C++20">
          <Text fontSize={13} color={THEME.inkSecondary}>
            Zero-dependency C++20 AES-256-GCM and RFC 5869 HKDF-SHA256 compiled once for iOS and Android.
          </Text>
          <ActionButton label="Run C++20 Crypto Suite" tone="primary" onPress={runE2EESuite} />

          {errorMsg !== undefined ? (
            <Text fontSize={13} color={THEME.red}>
              {errorMsg}
            </Text>
          ) : null}

          {report !== undefined ? (
            <View layout={{ gap: 12, paddingTop: 4 }}>
              <Hairline />
              <View layout={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' }}>
                <Text fontSize={32} fontWeight="bold" color={THEME.ink}>
                  {`${report.throughputMbPerSec.toFixed(2)} MB/s`}
                </Text>
                <Text fontSize={13} color={THEME.inkSecondary}>
                  {`400 KB in ${report.elapsedMs.toFixed(1)} ms`}
                </Text>
              </View>

              <View layout={{ flexDirection: 'row', gap: 10 }}>
                <StatCell label="Frames" value={`${report.encryptedFrames}`} />
                <StatCell label="Ratchets" value={`${report.keyRatchets}`} valueColor={THEME.nitro} />
              </View>

              <View layout={{ gap: 10 }}>
                {report.assertions.map((row, idx) => (
                  <View key={row.title} layout={{ gap: 4 }}>
                    {idx > 0 ? <Hairline /> : null}
                    <View
                      layout={{
                        flexDirection: 'row',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        paddingTop: idx > 0 ? 8 : 0,
                        gap: 10,
                      }}
                    >
                      <View layout={{ flex: 1, gap: 2 }}>
                        <Text fontSize={14} fontWeight="semibold" color={THEME.ink}>
                          {row.title}
                        </Text>
                        <Text fontSize={12} color={THEME.inkSecondary}>
                          {row.detail}
                        </Text>
                      </View>
                      <StatusPill
                        label={row.passed ? 'Pass' : 'Fail'}
                        dotColor={row.passed ? THEME.greenBright : THEME.red}
                      />
                    </View>
                  </View>
                ))}
              </View>
            </View>
          ) : null}
        </Card>

        <Card
          title="Native Screen Capture"
          trailing={screenStatus.state.charAt(0).toUpperCase() + screenStatus.state.slice(1)}
          padding={0}
        >
          <ListRow
            title="Platform Support"
            subtitle="iOS ReplayKit · Android 14+ MediaProjection"
            value={screenStatus.isSupported ? 'Supported' : 'Unavailable'}
            valueColor={screenStatus.isSupported ? THEME.green : THEME.red}
            showDivider
          />
          {screenStatus.activeTrackId !== undefined ? (
            <ListRow title="Active Track" value={screenStatus.activeTrackId} showDivider />
          ) : null}
          <View layout={{ padding: 16, gap: 10 }}>
            {screenStatus.errorMessage !== undefined ? (
              <Text fontSize={12} color={THEME.red}>
                {screenStatus.errorMessage}
              </Text>
            ) : null}
            <View layout={{ flexDirection: 'row', gap: 10 }}>
              <ActionButton
                fill
                compact
                label="Start Capture"
                tone="dark"
                onPress={() => {
                  ScreenCapture.startCapture({ width: 1280, height: 720, fps: 30 })
                    .then(setScreenStatus)
                    .catch((err) => {
                      setScreenStatus({
                        state: 'error',
                        isSupported: ScreenCapture.isSupported(),
                        errorMessage: err instanceof Error ? err.message : String(err),
                      })
                    })
                }}
              />
              <ActionButton
                fill
                compact
                label="Stop"
                tone="neutral"
                onPress={() => {
                  ScreenCapture.stopCapture()
                    .then(() => setScreenStatus(ScreenCapture.getStatus()))
                    .catch(() => {})
                }}
              />
            </View>
          </View>
        </Card>
      </ScrollViewContent>
    </ScrollView>
  )
}
