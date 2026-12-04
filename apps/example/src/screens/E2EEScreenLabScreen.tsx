import { useCallback, useEffect, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'
import { ScreenCapture, type ScreenCaptureStatus } from 'nitro-ui-webrtc-screen'
import { ActionButton } from '../components/ActionButton'
import {
  MetricTile,
  ScreenHeader,
  SectionCard,
  StatusPill,
  THEME,
  TYPE,
  withAlpha,
} from '../components/DesignSystem'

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
    const sub = ScreenCapture.addOnStatusChangeListener((next) => {
      setScreenStatus(next)
    })
    return () => {
      sub.remove()
    }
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

      // 1. Round-trip throughput: 100 x 4 KB frames = 400 KB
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

      // 2. Tamper detection (flip 1 bit in GCM tag)
      const tampered = lastCiphertext.slice(0)
      const tamperedBytes = new Uint8Array(tampered)
      tamperedBytes[tamperedBytes.byteLength - 1] ^= 0x01
      let tamperRejected = false
      try {
        receiver.decryptFrame(tampered)
      } catch {
        tamperRejected = true
      }

      // 3. Forward-secret HKDF key ratcheting (+2 steps ahead)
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
            title: '100 × 4 KB SFrame AES-256-GCM Round-Trip',
            detail: `${elapsedMs.toFixed(1)} ms (${mbPerSec.toFixed(2)} MB/s enc + dec)`,
            passed: allMatch,
          },
          {
            title: '1-Bit Ciphertext Tamper Rejection',
            detail: `GCM tag verified — auth failures recorded: ${rStats.decryptionFailures}`,
            passed: tamperRejected,
          },
          {
            title: 'RFC 5869 HKDF-SHA256 Auto-Ratchet (+2 Steps)',
            detail: `Receiver advanced key ring automatically (${rStats.keyRatchets} ratchets)`,
            passed: ratchetOk,
          },
        ],
      })
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err))
    }
  }, [])

  const allPassed = report !== undefined && report.assertions.every((a) => a.passed)

  const screenColor =
    screenStatus.state === 'capturing' ? THEME.green : screenStatus.state === 'error' ? THEME.red : THEME.textSecondary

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
          title="E2EE & Screen"
          subtitle="Shared C++20 SFrame AES-256-GCM · ReplayKit / MediaProjection"
          badge={report ? (allPassed ? 'ALL PASS' : 'CHECK') : 'C++20'}
          badgeColor={report ? (allPassed ? THEME.green : THEME.red) : THEME.purple}
        />

        <SectionCard
          eyebrow="CRYPTO SUITE"
          title="SFrame AES-256-GCM"
          subtitle="One zero-dependency C++20 implementation, compiled for iOS and Android"
        >
          <ActionButton label="Run C++20 Crypto Suite" icon="lock" tone="primary" onPress={runE2EESuite} />

          {errorMsg !== undefined ? (
            <Text fontSize={TYPE.caption} fontWeight="medium" color={THEME.red}>
              {errorMsg}
            </Text>
          ) : null}

          {report !== undefined ? (
            <View layout={{ gap: 12 }}>
              <View
                style={{ background: withAlpha(THEME.green, 0x1a), cornerRadius: 16 }}
                layout={{ paddingHorizontal: 16, paddingVertical: 14, gap: 2 }}
              >
                <Text fontSize={TYPE.micro} fontWeight="semibold" color={THEME.green}>
                  ENCRYPT + DECRYPT THROUGHPUT
                </Text>
                <Text fontSize={34} fontWeight="bold" color={THEME.textPrimary}>
                  {`${report.throughputMbPerSec.toFixed(1)} MB/s`}
                </Text>
                <Text fontSize={11} color={THEME.textSecondary}>
                  {`400 KB round-trip in ${report.elapsedMs.toFixed(1)} ms`}
                </Text>
              </View>

              <View layout={{ flexDirection: 'row', gap: 8 }}>
                <MetricTile label="FRAMES" value={`${report.encryptedFrames}`} accent={THEME.cyan} />
                <MetricTile label="RATCHETS" value={`${report.keyRatchets}`} accent={THEME.purple} />
                <MetricTile
                  label="ASSERTIONS"
                  value={`${report.assertions.filter((a) => a.passed).length}/${report.assertions.length}`}
                  accent={allPassed ? THEME.green : THEME.red}
                />
              </View>

              <View layout={{ gap: 8 }}>
                {report.assertions.map((row) => {
                  const c = row.passed ? THEME.green : THEME.red
                  return (
                    <View
                      key={row.title}
                      style={{ background: THEME.surfaceRaised, cornerRadius: 14 }}
                      layout={{ padding: 12, flexDirection: 'row', alignItems: 'center', gap: 12 }}
                    >
                      <View
                        style={{ background: withAlpha(c, 0x2e), cornerRadius: 15 }}
                        layout={{ width: 30, height: 30, alignItems: 'center', justifyContent: 'center' }}
                      >
                        <Text fontSize={15} fontWeight="bold" color={c}>
                          {row.passed ? '✓' : '✕'}
                        </Text>
                      </View>
                      <View layout={{ flex: 1, gap: 2 }}>
                        <Text fontSize={13} fontWeight="semibold" color={THEME.textPrimary}>
                          {row.title}
                        </Text>
                        <Text fontSize={11} color={THEME.textSecondary}>
                          {row.detail}
                        </Text>
                      </View>
                    </View>
                  )
                })}
              </View>
            </View>
          ) : (
            <Text fontSize={TYPE.caption} color={THEME.textMuted} lineHeight={17}>
              Verifies AES-256-GCM encrypt/decrypt, authentication-tag tamper rejection, and forward-secret HKDF-SHA256 ratcheting natively in C++20.
            </Text>
          )}
        </SectionCard>

        <SectionCard
          eyebrow="SCREEN SHARE"
          title="Native screen capture"
          subtitle="iOS ReplayKit (in-app + broadcast extension) · Android MediaProjection"
          rightBadge={screenStatus.state.toUpperCase()}
          rightBadgeColor={screenColor}
        >
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile
              label="SUPPORTED"
              value={screenStatus.isSupported ? 'Yes' : 'No'}
              accent={screenStatus.isSupported ? THEME.green : THEME.red}
            />
            <MetricTile label="STATE" value={screenStatus.state} accent={screenColor} />
          </View>

          {screenStatus.activeTrackId !== undefined ? (
            <StatusPill label={`TRACK ${screenStatus.activeTrackId}`} color={THEME.cyan} />
          ) : null}
          {screenStatus.errorMessage !== undefined ? (
            <Text fontSize={11} fontWeight="medium" color={THEME.red}>
              {screenStatus.errorMessage}
            </Text>
          ) : null}

          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <ActionButton
              fill
              compact
              label="Start Capture"
              tone="primary"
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
              label="Stop Capture"
              tone="neutral"
              onPress={() => {
                ScreenCapture.stopCapture()
                  .then(() => setScreenStatus(ScreenCapture.getStatus()))
                  .catch(() => {})
              }}
            />
          </View>
        </SectionCard>
      </ScrollViewContent>
    </ScrollView>
  )
}
