export {
  EncryptedDataChannel,
  type DataChannelLike,
  type EncryptedDataChannelOptions,
  type EncryptedMessageEvent,
  type FrameCryptorInput,
  type FrameCryptorPair,
  type SendBinaryResult,
  type SendTextResult,
} from './EncryptedDataChannel'
export {
  attachFrameCryptor,
  attachFrameDecryptor,
  isNativeMediaEncryptionSupported,
  type MediaCryptorAttachment,
  type RtpReceiverLike,
  type RtpSenderLike,
} from './MediaFrameCryptor'
export { FrameCryptor } from './specs/FrameCryptor.nitro'
export { KeyProvider } from './specs/KeyProvider.nitro'
export type {
  FrameCryptorStats,
  KeyProviderOptions,
  SFrameCipherSuite,
} from './specs/types/E2EETypes'
