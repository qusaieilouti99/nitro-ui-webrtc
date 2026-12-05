import CryptoKit
import Foundation

// Non-nil 1-byte sentinel stored as Sendable `UInt` bitPattern so zero-length slices
// (empty plaintext, AAD, salt, or info) never pass a nil `baseAddress` into CryptoKit on
// older iOS 16–18 / macOS 13–15 runtimes while remaining Swift 6 strict-concurrency clean.
private let kEmptySentinelAddress: UInt = {
  let ptr = UnsafeMutablePointer<UInt8>.allocate(capacity: 1)
  ptr.initialize(to: 0)
  return UInt(bitPattern: ptr)
}()

@inline(__always)
private func makeReadBuffer(_ ptr: UnsafePointer<UInt8>?, _ len: UInt) -> UnsafeRawBufferPointer? {
  guard let count = Int(exactly: len) else { return nil }
  if count == 0 {
    return UnsafeRawBufferPointer(start: UnsafeRawPointer(bitPattern: kEmptySentinelAddress), count: 0)
  }
  guard let ptr else { return nil }
  return UnsafeRawBufferPointer(start: ptr, count: count)
}

@_cdecl("nitro_sframe_aes_gcm_encrypt")
public func nitro_sframe_aes_gcm_encrypt(
  _ key: UnsafePointer<UInt8>?,
  _ keyLen: UInt,
  _ nonce: UnsafePointer<UInt8>?,
  _ nonceLen: UInt,
  _ aad: UnsafePointer<UInt8>?,
  _ aadLen: UInt,
  _ pt: UnsafePointer<UInt8>?,
  _ ptLen: UInt,
  _ ctOut: UnsafeMutablePointer<UInt8>?,
  _ tagOut: UnsafeMutablePointer<UInt8>?
) -> Int32 {
  guard keyLen == 16 || keyLen == 32,
        nonceLen == 12,
        let tagOut,
        let keyBuf = makeReadBuffer(key, keyLen),
        let nonceBuf = makeReadBuffer(nonce, nonceLen),
        let aadBuf = makeReadBuffer(aad, aadLen),
        let ptBuf = makeReadBuffer(pt, ptLen)
  else {
    return -1
  }
  if ptBuf.count > 0 && ctOut == nil {
    return -1
  }

  do {
    let symmetricKey = SymmetricKey(data: keyBuf)
    let gcmNonce = try AES.GCM.Nonce(data: nonceBuf)
    let sealed = try AES.GCM.seal(ptBuf, using: symmetricKey, nonce: gcmNonce, authenticating: aadBuf)
    guard sealed.ciphertext.count == ptBuf.count, sealed.tag.count == 16 else {
      return -2
    }
    if ptBuf.count > 0, let ctOut {
      sealed.ciphertext.copyBytes(to: ctOut, count: ptBuf.count)
    }
    sealed.tag.copyBytes(to: tagOut, count: 16)
    return 0
  } catch {
    return -2
  }
}

@_cdecl("nitro_sframe_aes_gcm_decrypt")
public func nitro_sframe_aes_gcm_decrypt(
  _ key: UnsafePointer<UInt8>?,
  _ keyLen: UInt,
  _ nonce: UnsafePointer<UInt8>?,
  _ nonceLen: UInt,
  _ aad: UnsafePointer<UInt8>?,
  _ aadLen: UInt,
  _ ct: UnsafePointer<UInt8>?,
  _ ctLen: UInt,
  _ tag: UnsafePointer<UInt8>?,
  _ ptOut: UnsafeMutablePointer<UInt8>?
) -> Int32 {
  guard keyLen == 16 || keyLen == 32,
        nonceLen == 12,
        let tag,
        let keyBuf = makeReadBuffer(key, keyLen),
        let nonceBuf = makeReadBuffer(nonce, nonceLen),
        let aadBuf = makeReadBuffer(aad, aadLen),
        let ctBuf = makeReadBuffer(ct, ctLen)
  else {
    return -1
  }
  if ctBuf.count > 0 && ptOut == nil {
    return -1
  }

  do {
    let symmetricKey = SymmetricKey(data: keyBuf)
    let gcmNonce = try AES.GCM.Nonce(data: nonceBuf)
    let tagBuf = UnsafeRawBufferPointer(start: tag, count: 16)
    let sealedBox = try AES.GCM.SealedBox(nonce: gcmNonce, ciphertext: ctBuf, tag: tagBuf)
    var plaintext = try AES.GCM.open(sealedBox, using: symmetricKey, authenticating: aadBuf)
    defer {
      if !plaintext.isEmpty {
        plaintext.resetBytes(in: 0..<plaintext.count)
      }
    }
    guard plaintext.count == ctBuf.count else {
      return -2
    }
    if ctBuf.count > 0, let ptOut {
      plaintext.copyBytes(to: ptOut, count: ctBuf.count)
    }
    return 0
  } catch {
    return -2
  }
}

@_cdecl("nitro_sframe_hkdf_sha256")
public func nitro_sframe_hkdf_sha256(
  _ ikm: UnsafePointer<UInt8>?,
  _ ikmLen: UInt,
  _ salt: UnsafePointer<UInt8>?,
  _ saltLen: UInt,
  _ info: UnsafePointer<UInt8>?,
  _ infoLen: UInt,
  _ out: UnsafeMutablePointer<UInt8>?,
  _ outLen: UInt
) -> Int32 {
  guard let outCount = Int(exactly: outLen), outCount <= 255 * SHA256.byteCount else {
    return -1
  }
  if outCount == 0 {
    return 0
  }
  guard let out,
        let ikmBuf = makeReadBuffer(ikm, ikmLen),
        let saltBuf = makeReadBuffer(salt, saltLen),
        let infoBuf = makeReadBuffer(info, infoLen)
  else {
    return -1
  }

  let inputKey = SymmetricKey(data: ikmBuf)
  let derived = HKDF<SHA256>.deriveKey(
    inputKeyMaterial: inputKey,
    salt: saltBuf,
    info: infoBuf,
    outputByteCount: outCount
  )
  let copied: Bool = derived.withUnsafeBytes { raw in
    guard raw.count == outCount, let base = raw.baseAddress else { return false }
    UnsafeMutableRawPointer(out).copyMemory(from: base, byteCount: outCount)
    return true
  }
  return copied ? 0 : -2
}

@_cdecl("nitro_sframe_hkdf_sha512")
public func nitro_sframe_hkdf_sha512(
  _ ikm: UnsafePointer<UInt8>?,
  _ ikmLen: UInt,
  _ salt: UnsafePointer<UInt8>?,
  _ saltLen: UInt,
  _ info: UnsafePointer<UInt8>?,
  _ infoLen: UInt,
  _ out: UnsafeMutablePointer<UInt8>?,
  _ outLen: UInt
) -> Int32 {
  guard let outCount = Int(exactly: outLen), outCount <= 255 * SHA512.byteCount else {
    return -1
  }
  if outCount == 0 {
    return 0
  }
  guard let out,
        let ikmBuf = makeReadBuffer(ikm, ikmLen),
        let saltBuf = makeReadBuffer(salt, saltLen),
        let infoBuf = makeReadBuffer(info, infoLen)
  else {
    return -1
  }

  let inputKey = SymmetricKey(data: ikmBuf)
  let derived = HKDF<SHA512>.deriveKey(
    inputKeyMaterial: inputKey,
    salt: saltBuf,
    info: infoBuf,
    outputByteCount: outCount
  )
  let copied: Bool = derived.withUnsafeBytes { raw in
    guard raw.count == outCount, let base = raw.baseAddress else { return false }
    UnsafeMutableRawPointer(out).copyMemory(from: base, byteCount: outCount)
    return true
  }
  return copied ? 0 : -2
}
