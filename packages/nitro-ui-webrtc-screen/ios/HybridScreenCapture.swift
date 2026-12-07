internal import CoreAudioTypes
internal import CoreFoundation
internal import CoreMedia
internal import CoreVideo
internal import Darwin
internal import Foundation
internal import ImageIO
internal import NitroModules
internal import NitroWebRTCScreenAudioC
internal import NitroWebRTCSPI
internal import ReplayKit
internal import UIKit

final class HybridScreenCapture: HybridScreenCaptureSpec {
  private static let socketFileName = "nw.sock"
  private static let broadcastStartedNotification = "com.nitroui.webrtc.broadcast.started"
  private static let broadcastFinishedNotification = "com.nitroui.webrtc.broadcast.finished"
  private static let screenAudioStageId = "com.nitroui.screen.audio"
  private static let darwinObserverToken = NSObject()

  private static let lock = NSLock()
  private static var currentState: ScreenCaptureState = .idle
  private static var activeTrackId: String?
  private static var activeSource: NitroExternalVideoSource?
  private static var activeAudioMixer: ScreenAudioMixerBox?
  private static var activeAudioStageToken: NitroRegistrationToken?
  private static var activeAudioCaptured = false
  private static var activeAudioWarning: String?
  private static var broadcastReceiver: BroadcastSocketReceiver?
  private static var broadcastSessionObservedActive = false
  private static var isObservingBroadcastNotifications = false
  private static var lastError: String?
  private static var nextListenerId: UInt64 = 1
  private static var listeners: [UInt64: any Callback<(ScreenCaptureStatus), Void>] = [:]

  static func isSupported() throws -> Bool {
    return RPScreenRecorder.shared().isAvailable
  }

  static func isAudioCaptureSupported() throws -> Bool {
    return RPScreenRecorder.shared().isAvailable && NitroWebRTCSPI.shared.supportsNativeAudioProcessing
  }

  static func getStatus() throws -> ScreenCaptureStatus {
    return snapshotStatus()
  }

  static func setAudioGain(gain: Double) throws {
    let clamped = clampAudioGain(gain)
    lock.lock()
    let mixer = activeAudioMixer
    lock.unlock()
    mixer?.setGain(clamped)
  }

  static func setAudioMuted(muted: Bool) throws {
    lock.lock()
    let mixer = activeAudioMixer
    lock.unlock()
    mixer?.setMuted(muted)
  }

  static func startCapture(options: ScreenCaptureOptions) throws -> any Promise<ScreenCaptureStatus> {
    let promise = Promise___NitroWebRTCScreen__ScreenCaptureStatus.pending()

    if let extensionId = options.broadcastExtensionBundleId, !extensionId.isEmpty {
      startBroadcastExtensionCapture(
        extensionId: extensionId,
        options: options,
        promise: promise
      )
      return promise
    }

    // Zero-setup in-app ReplayKit capture feeding a live Chromium RTCVideoTrack.
    let recorder = RPScreenRecorder.shared()
    guard recorder.isAvailable else {
      let err = "ReplayKit screen capture is unavailable on this device."
      updateStatus(state: .error, trackId: nil, error: err)
      promise.reject(error: RuntimeError(err))
      return promise
    }

    teardownActiveSession(emitStopped: false)
    updateStatus(state: .starting, trackId: nil, error: nil)

    let dimensions = resolveCaptureDimensions(options: options)
    var createdTrackId: String?
    let externalSource: NitroExternalVideoSource
    do {
      externalSource = try NitroWebRTCSPI.shared.createExternalVideoSource(
        width: dimensions.width,
        height: dimensions.height,
        fps: dimensions.fps,
        onStop: {
          lock.lock()
          let expectedId = createdTrackId
          lock.unlock()
          stopCaptureFromTrack(expectedTrackId: expectedId)
        }
      )
    } catch {
      let err = error.localizedDescription
      updateStatus(state: .error, trackId: nil, error: err)
      promise.reject(error: RuntimeError(err))
      return promise
    }

    let audioSetup = setupAudioCaptureIfRequested(options: options)
    let trackId = externalSource.trackId

    lock.lock()
    createdTrackId = trackId
    activeSource = externalSource
    activeTrackId = trackId
    activeAudioMixer = audioSetup.mixer
    activeAudioStageToken = audioSetup.stageToken
    activeAudioCaptured = audioSetup.captured
    activeAudioWarning = audioSetup.warning
    lock.unlock()

    recorder.startCapture(handler: { sampleBuffer, sampleBufferType, error in
      if let error {
        lock.lock()
        let isCurrentSession = (activeTrackId == trackId)
        lock.unlock()
        if isCurrentSession {
          teardownActiveSession(emitStopped: false)
          updateStatus(state: .error, trackId: nil, error: error.localizedDescription)
        }
        return
      }

      if sampleBufferType == .audioApp {
        lock.lock()
        let mixer = (activeTrackId == trackId) ? activeAudioMixer : nil
        lock.unlock()
        mixer?.pushSampleBuffer(sampleBuffer)
        return
      }

      guard sampleBufferType == .video,
            let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else {
        return
      }
      lock.lock()
      let isCurrentSession = (activeTrackId == trackId)
      lock.unlock()
      guard isCurrentSession else { return }

      let timestampSec = CMTimeGetSeconds(CMSampleBufferGetPresentationTimeStamp(sampleBuffer))
      let timestampNs = timestampSec.isFinite ? Int64(timestampSec * 1_000_000_000) : 0
      let rotation = extractRotationDegrees(from: sampleBuffer)
      externalSource.pushFrame(
        NitroVideoFrame(
          pixelBuffer: pixelBuffer,
          rotation: rotation,
          timestampNs: timestampNs
        )
      )
    }, completionHandler: { error in
      if let error {
        lock.lock()
        let isCurrentSession = (activeTrackId == trackId)
        lock.unlock()
        if isCurrentSession {
          teardownActiveSession(emitStopped: false)
          updateStatus(state: .error, trackId: nil, error: error.localizedDescription)
        }
        promise.reject(error: RuntimeError(error.localizedDescription))
        return
      }

      lock.lock()
      let isCurrentSession = (activeTrackId == trackId)
      if isCurrentSession {
        currentState = .capturing
        lastError = nil
        let status = ScreenCaptureStatus(
          state: currentState,
          isSupported: RPScreenRecorder.shared().isAvailable,
          activeTrackId: activeTrackId,
          errorMessage: lastError,
          audioCaptured: activeAudioCaptured,
          audioWarning: activeAudioWarning
        )
        let activeListeners = Array(listeners.values)
        lock.unlock()

        for listener in activeListeners {
          listener.callAndForget(status)
        }
        promise.resolve(result: status)
      } else {
        let shouldStopRecorder = (activeTrackId == nil || broadcastReceiver != nil || currentState != .capturing)
        lock.unlock()

        // stopCapture() (or a superseding session) ended this request before the ReplayKit
        // permission prompt completed: immediately stop the recorder and reject cleanly.
        if shouldStopRecorder {
          recorder.stopCapture { _ in }
        }
        promise.reject(error: RuntimeError("Screen capture was stopped before permission completed."))
      }
    })

    return promise
  }

  static func stopCapture() throws -> any Promise<Void> {
    let promise = Promise_void.pending()
    let recorder = RPScreenRecorder.shared()

    teardownActiveSession(emitStopped: false)

    if recorder.isRecording {
      recorder.stopCapture { error in
        updateStatus(state: .stopped, trackId: nil, error: error?.localizedDescription)
        if let error {
          promise.reject(error: RuntimeError(error.localizedDescription))
        } else {
          promise.resolve(result: ())
        }
      }
    } else {
      updateStatus(state: .stopped, trackId: nil, error: nil)
      promise.resolve(result: ())
    }
    return promise
  }

  static func addOnStatusChangeListener(
    listener: any Callback<(ScreenCaptureStatus), Void>
  ) throws -> ListenerSubscription {
    lock.lock()
    let id = nextListenerId
    nextListenerId += 1
    listeners[id] = listener
    lock.unlock()

    return ListenerSubscription(remove: Callback_void.native {
      lock.lock()
      listeners.removeValue(forKey: id)
      lock.unlock()
    })
  }

  // MARK: - Broadcast Extension Host Receiver

  private static func startBroadcastExtensionCapture(
    extensionId: String,
    options: ScreenCaptureOptions,
    promise: Promise___NitroWebRTCScreen__ScreenCaptureStatus
  ) {
    teardownActiveSession(emitStopped: false)

    var preparedTrackId: String?

    if let appGroupId = options.appGroupId, !appGroupId.isEmpty {
      guard let containerURL = FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: appGroupId
      ) else {
        let err = "Unable to resolve App Group container '\(appGroupId)'. Verify App Group entitlements."
        updateStatus(state: .error, trackId: nil, error: err)
        promise.reject(error: RuntimeError(err))
        return
      }

      let socketPath = buildSocketPath(containerURL: containerURL)
      let dimensions = resolveCaptureDimensions(options: options)
      var createdTrackId: String?
      let externalSource: NitroExternalVideoSource
      do {
        externalSource = try NitroWebRTCSPI.shared.createExternalVideoSource(
          width: dimensions.width,
          height: dimensions.height,
          fps: dimensions.fps,
          onStop: {
            lock.lock()
            let expectedId = createdTrackId
            lock.unlock()
            stopCaptureFromTrack(expectedTrackId: expectedId)
          }
        )
      } catch {
        let err = error.localizedDescription
        updateStatus(state: .error, trackId: nil, error: err)
        promise.reject(error: RuntimeError(err))
        return
      }

      let audioSetup = setupAudioCaptureIfRequested(options: options)
      let trackId = externalSource.trackId

      let receiver = BroadcastSocketReceiver(
        socketPath: socketPath,
        onClientConnected: {
          lock.lock()
          if activeTrackId == trackId {
            broadcastSessionObservedActive = true
          }
          lock.unlock()
        },
        onFrame: { frame in
          lock.lock()
          let isCurrent = (activeTrackId == trackId)
          if isCurrent {
            broadcastSessionObservedActive = true
          }
          let needsCapturingTransition = (currentState == .starting && isCurrent)
          lock.unlock()
          if needsCapturingTransition {
            updateStatus(state: .capturing, trackId: trackId, error: nil)
          }
          externalSource.pushFrame(frame)
        },
        onAudio: { sampleRateHz, numChannels, pcmFlags, data, byteCount in
          lock.lock()
          let mixer = (activeTrackId == trackId) ? activeAudioMixer : nil
          lock.unlock()
          mixer?.pushPacket(
            sampleRateHz: sampleRateHz,
            numChannels: numChannels,
            pcmFlags: pcmFlags,
            data: data,
            byteCount: byteCount
          )
        }
      )

      do {
        try receiver.start()
      } catch {
        audioSetup.stageToken?.cancel()
        externalSource.end()
        let err = "Failed to start broadcast socket receiver: \(error.localizedDescription)"
        updateStatus(state: .error, trackId: nil, error: err)
        promise.reject(error: RuntimeError(err))
        return
      }

      lock.lock()
      createdTrackId = trackId
      activeSource = externalSource
      activeTrackId = trackId
      activeAudioMixer = audioSetup.mixer
      activeAudioStageToken = audioSetup.stageToken
      activeAudioCaptured = audioSetup.captured
      activeAudioWarning = audioSetup.warning
      broadcastReceiver = receiver
      broadcastSessionObservedActive = false
      lock.unlock()

      registerBroadcastDarwinObservers()
      preparedTrackId = trackId
    } else if options.captureAudio == true {
      lock.lock()
      activeAudioCaptured = false
      activeAudioWarning =
        "appGroupId is required to receive audio from a ReplayKit Broadcast Upload Extension."
      lock.unlock()
    }

    DispatchQueue.main.async {
      updateStatus(state: .starting, trackId: preparedTrackId, error: nil)
      let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
      picker.preferredExtension = extensionId
      picker.showsMicrophoneButton = false
      for subview in picker.subviews {
        if let button = subview as? UIButton {
          button.sendActions(for: .allTouchEvents)
          break
        }
      }
      promise.resolve(result: snapshotStatus())
    }
  }

  private static func setupAudioCaptureIfRequested(
    options: ScreenCaptureOptions
  ) -> (mixer: ScreenAudioMixerBox?, stageToken: NitroRegistrationToken?, captured: Bool, warning: String?) {
    guard options.captureAudio == true else {
      return (nil, nil, false, nil)
    }

    guard NitroWebRTCSPI.shared.supportsNativeAudioProcessing else {
      return (
        nil,
        nil,
        false,
        "Audio processing hooks (NWA1) are not available in this engine build."
      )
    }

    let initialGain = clampAudioGain(options.audioGain ?? 1.0)
    guard let mixer = ScreenAudioMixerBox(initialGain: initialGain) else {
      return (nil, nil, false, "Failed to initialize native screen audio mixer.")
    }

    do {
      let token = try NitroWebRTCSPI.shared.attachAudioStage(
        id: screenAudioStageId,
        stage: .mix,
        handle: mixer.bridgeToken
      )
      let hasLiveLocalAudio = NitroWebRTCSPI.shared.listAudioTracks().contains {
        $0.kind == .audio && $0.isLocal && $0.readyState == .live
      }
      let warning: String? = hasLiveLocalAudio
        ? nil
        : "No active local microphone audio track detected yet; screen audio will mix once microphone capture is active."
      return (mixer, token, true, warning)
    } catch {
      return (
        nil,
        nil,
        false,
        "Failed to attach screen audio mixer stage: \(error.localizedDescription)"
      )
    }
  }

  private static func registerBroadcastDarwinObservers() {
    lock.lock()
    if isObservingBroadcastNotifications {
      lock.unlock()
      return
    }
    isObservingBroadcastNotifications = true
    lock.unlock()

    let center = CFNotificationCenterGetDarwinNotifyCenter()
    let observer = Unmanaged.passUnretained(darwinObserverToken).toOpaque()

    CFNotificationCenterAddObserver(
      center,
      observer,
      { _, _, _, _, _ in
        HybridScreenCapture.handleBroadcastStartedNotification()
      },
      broadcastStartedNotification as CFString,
      nil,
      .deliverImmediately
    )

    CFNotificationCenterAddObserver(
      center,
      observer,
      { _, _, _, _, _ in
        HybridScreenCapture.handleBroadcastFinishedNotification()
      },
      broadcastFinishedNotification as CFString,
      nil,
      .deliverImmediately
    )
  }

  private static func unregisterBroadcastDarwinObservers() {
    lock.lock()
    let wasObserving = isObservingBroadcastNotifications
    isObservingBroadcastNotifications = false
    lock.unlock()

    guard wasObserving else { return }
    let center = CFNotificationCenterGetDarwinNotifyCenter()
    let observer = Unmanaged.passUnretained(darwinObserverToken).toOpaque()
    CFNotificationCenterRemoveObserver(
      center,
      observer,
      CFNotificationName(broadcastStartedNotification as CFString),
      nil
    )
    CFNotificationCenterRemoveObserver(
      center,
      observer,
      CFNotificationName(broadcastFinishedNotification as CFString),
      nil
    )
  }

  private static func handleBroadcastStartedNotification() {
    lock.lock()
    let trackId = activeTrackId
    let hasReceiver = broadcastReceiver != nil
    if hasReceiver {
      broadcastSessionObservedActive = true
    }
    lock.unlock()
    guard hasReceiver else { return }
    updateStatus(state: .capturing, trackId: trackId, error: nil)
  }

  private static func handleBroadcastFinishedNotification() {
    lock.lock()
    let shouldTeardown = (broadcastReceiver != nil && broadcastSessionObservedActive)
    lock.unlock()
    // Ignore stale Darwin "finished" notifications from a prior broadcast session if the
    // newly started session has not yet observed "started" or an active socket connection.
    guard shouldTeardown else { return }
    teardownActiveSession(emitStopped: true)
  }

  private static func stopCaptureFromTrack(expectedTrackId: String?) {
    lock.lock()
    let matchesActive = (expectedTrackId != nil && activeTrackId == expectedTrackId)
    lock.unlock()
    guard matchesActive else { return }

    teardownActiveSession(emitStopped: false)
    let recorder = RPScreenRecorder.shared()
    if recorder.isRecording {
      recorder.stopCapture { _ in
        updateStatus(state: .stopped, trackId: nil, error: nil)
      }
    } else {
      updateStatus(state: .stopped, trackId: nil, error: nil)
    }
  }

  private static func teardownActiveSession(emitStopped: Bool) {
    unregisterBroadcastDarwinObservers()

    lock.lock()
    let oldSource = activeSource
    let oldReceiver = broadcastReceiver
    let oldStageToken = activeAudioStageToken
    let oldMixer = activeAudioMixer
    broadcastReceiver = nil
    broadcastSessionObservedActive = false
    activeSource = nil
    activeTrackId = nil
    activeAudioStageToken = nil
    activeAudioMixer = nil
    activeAudioCaptured = false
    activeAudioWarning = nil
    lock.unlock()

    oldStageToken?.cancel()
    oldMixer?.reset()
    oldReceiver?.stop()
    oldSource?.end()

    if emitStopped {
      updateStatus(state: .stopped, trackId: nil, error: nil)
    }
  }

  // MARK: - Helpers

  private static func clampAudioGain(_ gain: Double) -> Float {
    guard gain.isFinite else { return 1.0 }
    return Float(min(max(gain, 0.0), 2.0))
  }

  private static func buildSocketPath(containerURL: URL) -> String {
    // Normalize /private/var/ -> /var/ (saves 8 bytes) so the App Group socket path fits
    // within Darwin's 104-byte sockaddr_un.sun_path limit on all physical iOS devices.
    var basePath = containerURL.path
    if basePath.hasPrefix("/private/var/") {
      basePath = "/var/" + basePath.dropFirst("/private/var/".count)
    }
    return (basePath as NSString).appendingPathComponent(socketFileName)
  }

  private static func resolveCaptureDimensions(
    options: ScreenCaptureOptions
  ) -> (width: Int32, height: Int32, fps: Int32) {
    let width = Int32(max(16, Int(options.width ?? 1280)))
    let height = Int32(max(16, Int(options.height ?? 720)))
    let fps = Int32(max(1, Int(options.fps ?? 30)))
    return (width, height, fps)
  }

  private static func extractRotationDegrees(from sampleBuffer: CMSampleBuffer) -> Int32 {
    guard let raw = CMGetAttachment(
      sampleBuffer,
      key: RPVideoSampleOrientationKey as CFString,
      attachmentModeOut: nil
    ) else {
      return 0
    }
    guard let num = raw as? NSNumber,
          let orientation = CGImagePropertyOrientation(rawValue: num.uint32Value) else {
      return 0
    }
    switch orientation {
    case .up, .upMirrored: return 0
    case .right, .rightMirrored: return 90
    case .down, .downMirrored: return 180
    case .left, .leftMirrored: return 270
    }
  }

  private static func snapshotStatus() -> ScreenCaptureStatus {
    lock.lock()
    defer { lock.unlock() }
    return ScreenCaptureStatus(
      state: currentState,
      isSupported: RPScreenRecorder.shared().isAvailable,
      activeTrackId: activeTrackId,
      errorMessage: lastError,
      audioCaptured: activeAudioCaptured,
      audioWarning: activeAudioWarning
    )
  }

  private static func updateStatus(state: ScreenCaptureState, trackId: String?, error: String?) {
    lock.lock()
    currentState = state
    activeTrackId = trackId
    lastError = error
    if state == .idle || state == .stopped || state == .error {
      activeAudioCaptured = false
      activeAudioWarning = nil
    }
    let status = ScreenCaptureStatus(
      state: currentState,
      isSupported: RPScreenRecorder.shared().isAvailable,
      activeTrackId: activeTrackId,
      errorMessage: lastError,
      audioCaptured: activeAudioCaptured,
      audioWarning: activeAudioWarning
    )
    let activeListeners = Array(listeners.values)
    lock.unlock()

    for listener in activeListeners {
      listener.callAndForget(status)
    }
  }
}

// MARK: - ARC-Managed Native ScreenAudioMixer Wrapper

private final class ScreenAudioMixerBox {
  private static let maxSupportedChannels = 8
  private static let pcmFlagIsFloat32: UInt32 = 1 << 0
  private static let pcmFlagIsBigEndian: UInt32 = 1 << 1
  private static let pcmFlagIsNonInterleaved: UInt32 = 1 << 2

  private let mixer: OpaquePointer
  let bridgeToken: Int64

  init?(initialGain: Float) {
    guard let created = nitro_screen_audio_mixer_create(initialGain) else {
      return nil
    }
    let token = nitro_screen_audio_mixer_register_bridge(created)
    guard token != 0 else {
      nitro_screen_audio_mixer_destroy(created)
      return nil
    }
    self.mixer = created
    self.bridgeToken = token
  }

  deinit {
    nitro_screen_audio_mixer_destroy(mixer)
  }

  func setGain(_ gain: Float) {
    nitro_screen_audio_mixer_set_gain(mixer, gain)
  }

  func setMuted(_ muted: Bool) {
    nitro_screen_audio_mixer_set_muted(mixer, muted ? 1 : 0)
  }

  func reset() {
    nitro_screen_audio_mixer_reset(mixer)
  }

  /// Extracts LPCM samples from a ReplayKit `.audioApp` `CMSampleBuffer` (handling Int16 or
  /// Float32, Big-Endian or Little-Endian, Interleaved or Non-Interleaved layouts) and pushes
  /// them into the real-time-safe C11 `ScreenAudioMixer`.
  func pushSampleBuffer(_ sampleBuffer: CMSampleBuffer) {
    guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
          let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc) else {
      return
    }
    let asbd = asbdPtr.pointee
    guard asbd.mFormatID == kAudioFormatLinearPCM,
          asbd.mSampleRate.isFinite,
          asbd.mSampleRate >= 8000,
          asbd.mSampleRate <= 192000,
          asbd.mChannelsPerFrame >= 1,
          asbd.mChannelsPerFrame <= UInt32(Self.maxSupportedChannels) else {
      return
    }

    let numFrames = CMSampleBufferGetNumSamples(sampleBuffer)
    guard numFrames > 0 else { return }

    let sampleRateHz = Int32(asbd.mSampleRate.rounded())
    let numChannels = Int32(asbd.mChannelsPerFrame)
    let flags = asbd.mFormatFlags
    let isFloat = (flags & kAudioFormatFlagIsFloat) != 0
    let isSignedInt = (flags & kAudioFormatFlagIsSignedInteger) != 0
    let isBigEndian = (flags & kAudioFormatFlagIsBigEndian) != 0
    let isNonInterleaved = (flags & kAudioFormatFlagIsNonInterleaved) != 0
    let bitsPerChannel = asbd.mBitsPerChannel

    guard (isFloat && bitsPerChannel == 32) || (isSignedInt && bitsPerChannel == 16) else {
      return
    }

    var neededSize = 0
    let sizeStatus = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
      sampleBuffer,
      bufferListSizeNeededOut: &neededSize,
      bufferListOut: nil,
      bufferListSize: 0,
      blockBufferAllocator: nil,
      blockBufferMemoryAllocator: nil,
      flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
      blockBufferOut: nil
    )
    guard sizeStatus == noErr, neededSize >= MemoryLayout<AudioBufferList>.size else {
      return
    }

    var blockBuffer: CMBlockBuffer?
    withUnsafeTemporaryAllocation(
      byteCount: neededSize,
      alignment: MemoryLayout<AudioBufferList>.alignment
    ) { rawBuf in
      guard let base = rawBuf.baseAddress else { return }
      let ablPtr = base.assumingMemoryBound(to: AudioBufferList.self)
      let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
        sampleBuffer,
        bufferListSizeNeededOut: nil,
        bufferListOut: ablPtr,
        bufferListSize: neededSize,
        blockBufferAllocator: kCFAllocatorDefault,
        blockBufferMemoryAllocator: kCFAllocatorDefault,
        flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
        blockBufferOut: &blockBuffer
      )
      guard status == noErr else { return }

      withExtendedLifetime(blockBuffer) {
        let buffers = UnsafeMutableAudioBufferListPointer(ablPtr)
        guard !buffers.isEmpty else { return }

        if isNonInterleaved {
          let chCount = min(Int(numChannels), min(buffers.count, Self.maxSupportedChannels))
          guard chCount > 0 else { return }

          if isFloat {
            let bytesPerSample = MemoryLayout<Float>.size
            var actualFrames = Int(numFrames)
            for c in 0..<chCount {
              guard buffers[c].mData != nil else { return }
              actualFrames = min(actualFrames, Int(buffers[c].mDataByteSize) / bytesPerSample)
            }
            guard actualFrames > 0 else { return }

            if !isBigEndian {
              var ptrs = [UnsafePointer<Float>?](repeating: nil, count: chCount)
              for c in 0..<chCount {
                ptrs[c] = UnsafePointer(buffers[c].mData!.assumingMemoryBound(to: Float.self))
              }
              ptrs.withUnsafeBufferPointer { buf in
                nitro_screen_audio_mixer_push_pcm_f32_planar(
                  mixer,
                  buf.baseAddress,
                  actualFrames,
                  sampleRateHz,
                  Int32(chCount)
                )
              }
            } else {
              let totalSamples = actualFrames * chCount
              withUnsafeTemporaryAllocation(of: Float.self, capacity: totalSamples) { swapped in
                for c in 0..<chCount {
                  let srcBytes = buffers[c].mData!.assumingMemoryBound(to: UInt8.self)
                  let dstOffset = c * actualFrames
                  for i in 0..<actualFrames {
                    let b0 = UInt32(srcBytes[i * 4])
                    let b1 = UInt32(srcBytes[i * 4 + 1])
                    let b2 = UInt32(srcBytes[i * 4 + 2])
                    let b3 = UInt32(srcBytes[i * 4 + 3])
                    let bits = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3
                    swapped[dstOffset + i] = Float(bitPattern: bits)
                  }
                }
                nitro_screen_audio_mixer_push_pcm_f32(
                  mixer,
                  swapped.baseAddress,
                  actualFrames,
                  sampleRateHz,
                  Int32(chCount),
                  1
                )
              }
            }
          } else {
            let bytesPerSample = MemoryLayout<Int16>.size
            var actualFrames = Int(numFrames)
            for c in 0..<chCount {
              guard buffers[c].mData != nil else { return }
              actualFrames = min(actualFrames, Int(buffers[c].mDataByteSize) / bytesPerSample)
            }
            guard actualFrames > 0 else { return }

            var ptrs = [UnsafePointer<Int16>?](repeating: nil, count: chCount)
            for c in 0..<chCount {
              ptrs[c] = UnsafePointer(buffers[c].mData!.assumingMemoryBound(to: Int16.self))
            }
            ptrs.withUnsafeBufferPointer { buf in
              nitro_screen_audio_mixer_push_pcm_i16_planar(
                mixer,
                buf.baseAddress,
                actualFrames,
                sampleRateHz,
                Int32(chCount),
                isBigEndian ? 1 : 0
              )
            }
          }
        } else {
          let buf = buffers[0]
          guard let data = buf.mData, buf.mDataByteSize > 0 else { return }

          if isFloat {
            let bytesPerFrame = Int(numChannels) * MemoryLayout<Float>.size
            let actualFrames = min(Int(numFrames), Int(buf.mDataByteSize) / bytesPerFrame)
            guard actualFrames > 0 else { return }

            if !isBigEndian {
              nitro_screen_audio_mixer_push_pcm_f32(
                mixer,
                data.assumingMemoryBound(to: Float.self),
                actualFrames,
                sampleRateHz,
                numChannels,
                0
              )
            } else {
              let totalSamples = actualFrames * Int(numChannels)
              withUnsafeTemporaryAllocation(of: Float.self, capacity: totalSamples) { swapped in
                let srcBytes = data.assumingMemoryBound(to: UInt8.self)
                for i in 0..<totalSamples {
                  let b0 = UInt32(srcBytes[i * 4])
                  let b1 = UInt32(srcBytes[i * 4 + 1])
                  let b2 = UInt32(srcBytes[i * 4 + 2])
                  let b3 = UInt32(srcBytes[i * 4 + 3])
                  let bits = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3
                  swapped[i] = Float(bitPattern: bits)
                }
                nitro_screen_audio_mixer_push_pcm_f32(
                  mixer,
                  swapped.baseAddress,
                  actualFrames,
                  sampleRateHz,
                  numChannels,
                  0
                )
              }
            }
          } else {
            let bytesPerFrame = Int(numChannels) * MemoryLayout<Int16>.size
            let actualFrames = min(Int(numFrames), Int(buf.mDataByteSize) / bytesPerFrame)
            guard actualFrames > 0 else { return }

            nitro_screen_audio_mixer_push_pcm_i16(
              mixer,
              data.assumingMemoryBound(to: Int16.self),
              actualFrames,
              sampleRateHz,
              numChannels,
              0,
              isBigEndian ? 1 : 0
            )
          }
        }
      }
    }
  }

  /// Pushes a decoded `'PCM1'` audio packet received from the Broadcast Upload Extension socket.
  /// `data` must be at least 4-byte aligned.
  func pushPacket(
    sampleRateHz: Int32,
    numChannels: Int32,
    pcmFlags: UInt32,
    data: UnsafeRawPointer,
    byteCount: Int
  ) {
    guard sampleRateHz >= 8000, sampleRateHz <= 192000,
          numChannels >= 1, numChannels <= Int32(Self.maxSupportedChannels),
          byteCount > 0 else {
      return
    }

    let isFloat = (pcmFlags & Self.pcmFlagIsFloat32) != 0
    let isBigEndian = (pcmFlags & Self.pcmFlagIsBigEndian) != 0
    let isNonInterleaved = (pcmFlags & Self.pcmFlagIsNonInterleaved) != 0

    if isFloat {
      let bytesPerFrame = Int(numChannels) * MemoryLayout<Float>.size
      let frames = byteCount / bytesPerFrame
      guard frames > 0 else { return }

      if !isBigEndian {
        nitro_screen_audio_mixer_push_pcm_f32(
          mixer,
          data.assumingMemoryBound(to: Float.self),
          frames,
          sampleRateHz,
          numChannels,
          isNonInterleaved ? 1 : 0
        )
      } else {
        let totalSamples = frames * Int(numChannels)
        withUnsafeTemporaryAllocation(of: Float.self, capacity: totalSamples) { swapped in
          let srcBytes = data.assumingMemoryBound(to: UInt8.self)
          for i in 0..<totalSamples {
            let b0 = UInt32(srcBytes[i * 4])
            let b1 = UInt32(srcBytes[i * 4 + 1])
            let b2 = UInt32(srcBytes[i * 4 + 2])
            let b3 = UInt32(srcBytes[i * 4 + 3])
            let bits = (b0 << 24) | (b1 << 16) | (b2 << 8) | b3
            swapped[i] = Float(bitPattern: bits)
          }
          nitro_screen_audio_mixer_push_pcm_f32(
            mixer,
            swapped.baseAddress,
            frames,
            sampleRateHz,
            numChannels,
            isNonInterleaved ? 1 : 0
          )
        }
      }
    } else {
      let bytesPerFrame = Int(numChannels) * MemoryLayout<Int16>.size
      let frames = byteCount / bytesPerFrame
      guard frames > 0 else { return }

      nitro_screen_audio_mixer_push_pcm_i16(
        mixer,
        data.assumingMemoryBound(to: Int16.self),
        frames,
        sampleRateHz,
        numChannels,
        isNonInterleaved ? 1 : 0,
        isBigEndian ? 1 : 0
      )
    }
  }
}

// MARK: - App Group Unix Domain Socket Broadcast Receiver

private final class BroadcastSocketReceiver {
  private static let headerByteCount = 28
  private static let maxPayloadBytes = 64 * 1024 * 1024
  private static let maxAudioPayloadBytes = 256 * 1024
  private static let audioPacketFormat: UInt32 = 0x50434D31 // 'PCM1'
  private static let maxPoolBufferCount = 6
  private static let stopControlByte: UInt8 = 0x01

  private let socketPath: String
  private let onClientConnected: (() -> Void)?
  private let onFrame: (NitroVideoFrame) -> Void
  private let onAudio: ((Int32, Int32, UInt32, UnsafeRawPointer, Int) -> Void)?
  private let queue = DispatchQueue(
    label: "com.nitroui.webrtcscreen.broadcast.receiver",
    qos: .userInteractive
  )
  private let fdLock = NSLock()
  private var listenFD: Int32 = -1
  private var clientFD: Int32 = -1
  private var isRunning = false

  private var pixelBufferPool: CVPixelBufferPool?
  private var poolWidth: Int = 0
  private var poolHeight: Int = 0
  private var poolFormat: OSType = 0
  private var payloadScratch = [UInt8]()
  // 4-byte aligned backing store for incoming 'PCM1' audio packets.
  private var audioPayloadWords = [UInt32]()

  init(
    socketPath: String,
    onClientConnected: (() -> Void)? = nil,
    onFrame: @escaping (NitroVideoFrame) -> Void,
    onAudio: ((Int32, Int32, UInt32, UnsafeRawPointer, Int) -> Void)? = nil
  ) {
    self.socketPath = socketPath
    self.onClientConnected = onClientConnected
    self.onFrame = onFrame
    self.onAudio = onAudio
  }

  func start() throws {
    unlink(socketPath)

    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else {
      throw POSIXError(.EIO)
    }
    var noSigPipe: Int32 = 1
    setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = socketPath.utf8CString
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard pathBytes.count <= maxLen else {
      close(fd)
      throw NSError(
        domain: "NitroWebRTCScreen",
        code: Int(ENAMETOOLONG),
        userInfo: [
          NSLocalizedDescriptionKey:
            "App Group Unix socket path exceeds Darwin's \(maxLen)-byte sun_path limit (\(pathBytes.count) bytes): \(socketPath)"
        ]
      )
    }
    withUnsafeMutableBytes(of: &addr.sun_path) { raw in
      for i in 0..<pathBytes.count {
        raw[i] = UInt8(bitPattern: pathBytes[i])
      }
    }

    let bindRes = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
        Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    guard bindRes == 0 else {
      close(fd)
      throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }

    guard Darwin.listen(fd, 2) == 0 else {
      close(fd)
      unlink(socketPath)
      throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
    }

    fdLock.lock()
    listenFD = fd
    isRunning = true
    fdLock.unlock()

    queue.async { [weak self] in
      self?.acceptLoop(listenFD: fd)
    }
  }

  func stop() {
    fdLock.lock()
    isRunning = false
    let lfd = listenFD
    listenFD = -1
    if clientFD >= 0 {
      // Send a 1-byte stop signal and shut down while holding fdLock so acceptLoop cannot
      // close clientFD concurrently, and so the Broadcast Upload Extension immediately stops
      // even when the screen is static.
      var stopSignal = Self.stopControlByte
      _ = withUnsafeBytes(of: &stopSignal) { raw -> Int in
        guard let base = raw.baseAddress else { return -1 }
        return Darwin.send(clientFD, base, 1, MSG_DONTWAIT)
      }
      shutdown(clientFD, SHUT_RDWR)
      clientFD = -1
    }
    fdLock.unlock()

    if lfd >= 0 {
      shutdown(lfd, SHUT_RDWR)
      close(lfd)
    }
    unlink(socketPath)

    queue.async { [weak self] in
      guard let self else { return }
      if let pool = self.pixelBufferPool {
        CVPixelBufferPoolFlush(pool, .excessBuffers)
      }
      self.pixelBufferPool = nil
      self.payloadScratch.removeAll(keepingCapacity: false)
      self.audioPayloadWords.removeAll(keepingCapacity: false)
    }
  }

  private func acceptLoop(listenFD: Int32) {
    while true {
      fdLock.lock()
      let running = isRunning
      fdLock.unlock()
      if !running { break }

      let accepted = Darwin.accept(listenFD, nil, nil)
      if accepted < 0 {
        if errno == EINTR { continue }
        break
      }

      var noSigPipe: Int32 = 1
      setsockopt(accepted, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

      fdLock.lock()
      if !isRunning {
        fdLock.unlock()
        close(accepted)
        break
      }
      clientFD = accepted
      fdLock.unlock()

      onClientConnected?()
      readFrames(from: accepted)

      fdLock.lock()
      if clientFD == accepted {
        clientFD = -1
      }
      fdLock.unlock()
      close(accepted)
    }
  }

  private func readFrames(from fd: Int32) {
    var headerBytes = [UInt8](repeating: 0, count: Self.headerByteCount)

    while true {
      let shouldContinue = autoreleasepool { () -> Bool in
        let headerOk = headerBytes.withUnsafeMutableBytes { buf -> Bool in
          guard let base = buf.baseAddress else { return false }
          return readExact(fd, base, Self.headerByteCount)
        }
        guard headerOk else { return false }

        let field0 = readUInt32LE(headerBytes, offset: 0)
        let field1 = readUInt32LE(headerBytes, offset: 4)
        let formatCode = readUInt32LE(headerBytes, offset: 8)
        let field3 = readUInt32LE(headerBytes, offset: 12)
        let timestampNs = readInt64LE(headerBytes, offset: 16)
        let byteCount = Int(readUInt32LE(headerBytes, offset: 24))

        // Handle 'PCM1' audio packets before checking video dimension bounds (sampleRate > 8192).
        if formatCode == Self.audioPacketFormat {
          guard field0 >= 8000, field0 <= 192000,
                field1 >= 1, field1 <= 8,
                byteCount > 0, byteCount <= Self.maxAudioPayloadBytes else {
            return false
          }

          let requiredWords = (byteCount + 3) / 4
          if audioPayloadWords.count < requiredWords {
            audioPayloadWords = [UInt32](repeating: 0, count: requiredWords)
          }

          let audioOk = audioPayloadWords.withUnsafeMutableBytes { buf -> Bool in
            guard let base = buf.baseAddress else { return false }
            return readExact(fd, base, byteCount)
          }
          guard audioOk else { return false }

          if let onAudio {
            audioPayloadWords.withUnsafeBytes { raw in
              guard let base = raw.baseAddress else { return }
              onAudio(Int32(field0), Int32(field1), field3, base, byteCount)
            }
          }
          return true
        }

        let width = Int(field0)
        let height = Int(field1)
        let pixelFormat = OSType(formatCode)
        let rotationDeg = field3

        guard width > 0, height > 0, width <= 8192, height <= 8192,
              byteCount > 0, byteCount <= Self.maxPayloadBytes else {
          return false
        }

        if payloadScratch.count < byteCount {
          payloadScratch = [UInt8](repeating: 0, count: byteCount)
        }

        let payloadOk = payloadScratch.withUnsafeMutableBytes { buf -> Bool in
          guard let base = buf.baseAddress else { return false }
          return readExact(fd, base, byteCount)
        }
        guard payloadOk else { return false }

        guard let pixelBuffer = buildPixelBuffer(
          width: width,
          height: height,
          pixelFormat: pixelFormat,
          byteCount: byteCount
        ) else {
          return true
        }

        let rotation = normalizedRotationDegrees(rotationDeg)
        let frame = NitroVideoFrame(
          pixelBuffer: pixelBuffer,
          rotation: rotation,
          timestampNs: timestampNs
        )
        onFrame(frame)
        return true
      }
      if !shouldContinue { break }
    }
  }

  private func buildPixelBuffer(
    width: Int,
    height: Int,
    pixelFormat: OSType,
    byteCount: Int
  ) -> CVPixelBuffer? {
    let isNV12 = (
      pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange ||
      pixelFormat == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
    )
    let isBGRA = (pixelFormat == kCVPixelFormatType_32BGRA)
    guard isNV12 || isBGRA else { return nil }

    let targetFormat: OSType = isBGRA
      ? kCVPixelFormatType_32BGRA
      : pixelFormat

    guard let pb = dequeuePixelBuffer(width: width, height: height, format: targetFormat) else {
      return nil
    }

    CVPixelBufferLockBaseAddress(pb, [])
    defer { CVPixelBufferUnlockBaseAddress(pb, []) }

    return payloadScratch.withUnsafeBytes { rawPayload -> CVPixelBuffer? in
      guard let srcBase = rawPayload.baseAddress else { return nil }

      if isNV12 {
        let ySize = width * height
        let uvRowBytes = ((width + 1) / 2) * 2
        let uvHeight = (height + 1) / 2
        let uvSize = uvRowBytes * uvHeight
        guard byteCount >= ySize + uvSize,
              let dstY = CVPixelBufferGetBaseAddressOfPlane(pb, 0),
              let dstUV = CVPixelBufferGetBaseAddressOfPlane(pb, 1) else {
          return nil
        }

        let dstYStride = CVPixelBufferGetBytesPerRowOfPlane(pb, 0)
        if dstYStride == width {
          memcpy(dstY, srcBase, ySize)
        } else {
          for row in 0..<height {
            memcpy(dstY.advanced(by: row * dstYStride), srcBase.advanced(by: row * width), width)
          }
        }

        let srcUV = srcBase.advanced(by: ySize)
        let dstUVStride = CVPixelBufferGetBytesPerRowOfPlane(pb, 1)
        if dstUVStride == uvRowBytes {
          memcpy(dstUV, srcUV, uvSize)
        } else {
          for row in 0..<uvHeight {
            memcpy(
              dstUV.advanced(by: row * dstUVStride),
              srcUV.advanced(by: row * uvRowBytes),
              uvRowBytes
            )
          }
        }
        return pb
      } else {
        let rowBytes = width * 4
        guard byteCount >= rowBytes * height,
              let dstBase = CVPixelBufferGetBaseAddress(pb) else {
          return nil
        }
        let dstStride = CVPixelBufferGetBytesPerRow(pb)
        if dstStride == rowBytes {
          memcpy(dstBase, srcBase, rowBytes * height)
        } else {
          for row in 0..<height {
            memcpy(dstBase.advanced(by: row * dstStride), srcBase.advanced(by: row * rowBytes), rowBytes)
          }
        }
        return pb
      }
    }
  }

  private func dequeuePixelBuffer(width: Int, height: Int, format: OSType) -> CVPixelBuffer? {
    if pixelBufferPool == nil || poolWidth != width || poolHeight != height || poolFormat != format {
      if let oldPool = pixelBufferPool {
        CVPixelBufferPoolFlush(oldPool, .excessBuffers)
      }
      var createdPool: CVPixelBufferPool?
      let poolAttrs: [CFString: Any] = [
        kCVPixelBufferPoolMinimumBufferCountKey: 2,
      ]
      let bufferAttrs: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: format,
        kCVPixelBufferWidthKey: width,
        kCVPixelBufferHeightKey: height,
        kCVPixelBufferIOSurfacePropertiesKey: [:] as [CFString: Any],
        kCVPixelBufferMetalCompatibilityKey: true,
      ]
      CVPixelBufferPoolCreate(
        kCFAllocatorDefault,
        poolAttrs as CFDictionary,
        bufferAttrs as CFDictionary,
        &createdPool
      )
      pixelBufferPool = createdPool
      poolWidth = width
      poolHeight = height
      poolFormat = format
    }

    guard let pool = pixelBufferPool else { return nil }
    let auxAttrs: [CFString: Any] = [
      kCVPixelBufferPoolAllocationThresholdKey: Self.maxPoolBufferCount,
    ]
    var out: CVPixelBuffer?
    let status = CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(
      kCFAllocatorDefault,
      pool,
      auxAttrs as CFDictionary,
      &out
    )
    return status == kCVReturnSuccess ? out : nil
  }

  private func readExact(_ fd: Int32, _ dst: UnsafeMutableRawPointer, _ length: Int) -> Bool {
    var offset = 0
    while offset < length {
      let n = Darwin.recv(fd, dst.advanced(by: offset), length - offset, 0)
      if n > 0 {
        offset += n
      } else if n < 0 && errno == EINTR {
        continue
      } else {
        return false
      }
    }
    return true
  }

  private func readUInt32LE(_ bytes: [UInt8], offset: Int) -> UInt32 {
    return UInt32(bytes[offset])
      | (UInt32(bytes[offset + 1]) << 8)
      | (UInt32(bytes[offset + 2]) << 16)
      | (UInt32(bytes[offset + 3]) << 24)
  }

  private func readInt64LE(_ bytes: [UInt8], offset: Int) -> Int64 {
    var value: UInt64 = 0
    for i in 0..<8 {
      value |= UInt64(bytes[offset + i]) << UInt64(i * 8)
    }
    return Int64(bitPattern: value)
  }

  private func normalizedRotationDegrees(_ deg: UInt32) -> Int32 {
    switch deg {
    case 90: return 90
    case 180: return 180
    case 270: return 270
    default: return 0
    }
  }
}
