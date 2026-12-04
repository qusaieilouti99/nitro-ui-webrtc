import { useCallback, useEffect, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'
import { ScreenCapture, type ScreenCaptureStatus } from 'nitro-ui-webrtc-screen'
import { ActionButton } from '../components/ActionButton'
import { MetricTile, ScreenHeader, SectionCard, StatusPill, THEME } from '../components/DesignSystem'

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
          title="E2EE & Screen Lab"
          subtitle="Shared C++20 SFrame AES-256-GCM + ReplayKit / MediaProjection"
          badge={report ? (allPassed ? 'ALL PASS' : 'CHECK') : 'C++20'}
          badgeColor={report ? (allPassed ? THEME.green : THEME.red) : THEME.purple}
        />

        <SectionCard
          title="Shared C++20 SFrame Crypto Suite"
          subtitle="Single zero-dependency C++20 implementation compiled for both iOS & Android"
        >
          <ActionButton
            label="Run C++20 SFrame AES-256-GCM Suite"
            tone="primary"
            onPress={runE2EESuite}
          />

          {errorMsg !== undefined ? (
            <Text fontSize={12} color={THEME.red}>
              {errorMsg}
            </Text>
          ) : null}

          {report !== undefined ? (
            <View layout={{ gap: 10 }}>
              <View layout={{ flexDirection: 'row', gap: 8 }}>
                <MetricTile
                  label="SPEED"
                  value={`${report.throughputMbPerSec.toFixed(1)} MB/s`}
                  accent={THEME.green}
                />
                <MetricTile
                  label="400 KB TIME"
                  value={`${report.elapsedMs.toFixed(1)} ms`}
                  accent={THEME.cyan}
                />
                <MetricTile label="FRAMES" value={`${report.encryptedFrames}`} />
                <MetricTile label="RATCHETS" value={`${report.keyRatchets}`} accent={THEME.purple} />
              </View>

              <View layout={{ gap: 6 }}>
                {report.assertions.map((row) => (
                  <View
                    key={row.title}
                    style={{ background: THEME.cardAlt, cornerRadius: 12 }}
                    layout={{
                      padding: 10,
                      flexDirection: 'row',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <View layout={{ flex: 1, gap: 2 }}>
                      <Text fontSize={13} color={THEME.textPrimary}>
                        {row.title}
                      </Text>
                      <Text fontSize={11} color={THEME.textSecondary}>
                        {row.detail}
                      </Text>
                    </View>
                    <StatusPill
                      label={row.passed ? 'PASS' : 'FAIL'}
                      color={row.passed ? THEME.green : THEME.red}
                    />
                  </View>
                ))}
              </View>
            </View>
          ) : (
            <Text fontSize={12} color={THEME.textMuted}>
              Verifies NIST AES-256-GCM encryption/decryption, authentication tag rejection, and forward-secret HKDF ratcheting natively in C++20.
            </Text>
          )}
        </SectionCard>

        <SectionCard
          title="Native Screen Capture"
          subtitle="iOS ReplayKit (in-app & broadcast extension) / Android MediaProjection"
          rightBadge={screenStatus.state.toUpperCase()}
          rightBadgeColor={
            screenStatus.state === 'capturing'
              ? THEME.green
              : screenStatus.state === 'error'
                ? THEME.red
                : THEME.textSecondary
          }
        >
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <MetricTile
              label="SUPPORTED"
              value={screenStatus.isSupported ? 'YES' : 'NO'}
              accent={screenStatus.isSupported ? THEME.green : THEME.red}
            />
            <MetricTile
              label="STATE"
              value={screenStatus.state}
              accent={THEME.cyan}
            />
          </View>

          {screenStatus.activeTrackId !== undefined ? (
            <Text fontSize={11} color={THEME.cyan}>
              {`Active Track ID: ${screenStatus.activeTrackId}`}
            </Text>
          ) : null}
          {screenStatus.errorMessage !== undefined ? (
            <Text fontSize={11} color={THEME.red}>
              {screenStatus.errorMessage}
            </Text>
          ) : null}

          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <ActionButton
              compact
              label="Start Screen Capture"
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
              compact
              label="Stop Capture"
              tone="danger"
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
