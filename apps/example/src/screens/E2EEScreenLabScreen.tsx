import { useCallback, useEffect, useState } from 'react'
import { ScrollView, ScrollViewContent, Text, View, useSafeAreaInsets } from 'nitro-ui-renderer'
import { FrameCryptor, KeyProvider } from 'nitro-ui-webrtc-e2ee'
import { ScreenCapture, type ScreenCaptureStatus } from 'nitro-ui-webrtc-screen'
import { ActionButton } from '../components/ActionButton'

export function E2EEScreenLabScreen() {
  const insets = useSafeAreaInsets()
  const [e2eeLogs, setE2eeLogs] = useState<string[]>([
    'Tap "Run C++20 SFrame AES-256-GCM Suite" to test shared C++ encryption, tamper rejection, and HKDF key ratcheting.',
  ])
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
    const logs: string[] = []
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

      // 1. Round-trip throughput benchmark: 100 x 4 KB frames = 400 KB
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
        if (decBytes.byteLength !== frameSize || decBytes[0] !== sampleBytes[0] || decBytes[frameSize - 1] !== sampleBytes[frameSize - 1]) {
          allMatch = false
        }
      }
      const elapsedMs = performance.now() - t0
      const kbProcessed = (frameCount * frameSize) / 1024
      const mbPerSec = (kbProcessed / 1024) / Math.max(0.001, elapsedMs / 1000)
      logs.push(
        `1. Round-trip (${frameCount}×4KB): ${allMatch ? 'PASS' : 'FAIL'} in ${elapsedMs.toFixed(1)} ms (${mbPerSec.toFixed(2)} MB/s enc+dec)`
      )

      // 2. Tamper detection (flip 1 bit in authenticated ciphertext)
      const tampered = lastCiphertext.slice(0)
      const tamperedBytes = new Uint8Array(tampered)
      tamperedBytes[tamperedBytes.byteLength - 1] ^= 0x01
      let tamperRejected = false
      try {
        receiver.decryptFrame(tampered)
      } catch {
        tamperRejected = true
      }
      logs.push(`2. AES-256-GCM 1-bit tamper rejection: ${tamperRejected ? 'PASS' : 'FAIL'}`)

      // 3. Forward-secret HKDF key ratcheting (sender ratchets twice ahead of receiver)
      senderKeys.ratchetKey('alice', 0)
      senderKeys.ratchetKey('alice', 0)
      const postRatchetCipher = sender.encryptFrame(sample, 500)
      const postRatchetPlain = receiver.decryptFrame(postRatchetCipher)
      const ratchetOk = new Uint8Array(postRatchetPlain).byteLength === frameSize
      const rStats = receiver.getStats()
      logs.push(
        `3. HKDF Auto-Ratchet recovery (+2 steps): ${ratchetOk && rStats.keyRatchets === 2 ? 'PASS' : 'FAIL'} (ratchets=${rStats.keyRatchets})`
      )
      logs.push(
        `4. Stats — enc=${sender.getStats().encryptedFrames}, dec=${rStats.decryptedFrames}, authFail=${rStats.decryptionFailures}`
      )
    } catch (err) {
      logs.push(`FAIL: ${err instanceof Error ? err.message : String(err)}`)
    }
    setE2eeLogs(logs)
  }, [])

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
          E2EE & Screen Lab
        </Text>

        <View style={{ background: 0x16161dff, cornerRadius: 16 }} layout={{ padding: 14, gap: 10 }}>
          <Text fontSize={15} color="white">
            Shared C++20 SFrame (AES-256-GCM + HKDF)
          </Text>
          <ActionButton
            label="Run C++20 SFrame AES-256-GCM Suite"
            tone="primary"
            onPress={runE2EESuite}
          />
          {e2eeLogs.map((line, i) => (
            <Text key={i} fontSize={12} color={0xd4d4dfff}>
              {line}
            </Text>
          ))}
        </View>

        <View style={{ background: 0x16161dff, cornerRadius: 16 }} layout={{ padding: 14, gap: 10 }}>
          <Text fontSize={15} color="white">
            Native Screen Capture (ReplayKit / MediaProjection)
          </Text>
          <Text fontSize={12} color={0xb4b4c0ff}>
            {`Supported: ${screenStatus.isSupported ? 'YES' : 'NO'} | State: ${screenStatus.state}`}
          </Text>
          {screenStatus.activeTrackId !== undefined ? (
            <Text fontSize={12} color={0x7dd3fcff}>
              {`Active Track: ${screenStatus.activeTrackId}`}
            </Text>
          ) : null}
          {screenStatus.errorMessage !== undefined ? (
            <Text fontSize={12} color={0xffb4b4ff}>
              {screenStatus.errorMessage}
            </Text>
          ) : null}
          <View layout={{ flexDirection: 'row', gap: 8 }}>
            <ActionButton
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
              label="Stop"
              tone="danger"
              onPress={() => {
                ScreenCapture.stopCapture()
                  .then(() => setScreenStatus(ScreenCapture.getStatus()))
                  .catch(() => {})
              }}
            />
          </View>
        </View>
      </ScrollViewContent>
    </ScrollView>
  )
}
