// swift-tools-version: 6.4

import Foundation
import PackageDescription

let name = "NitroWebRTC"
let generated = "nitrogen/generated"
let nitroDependencies: [Target.Dependency] = [
  .product(name: "NitroModules", package: "nitro-core"),
]
let cxxSettings: [CXXSetting] = [
  .define("DEBUG", .when(configuration: .debug)),
  .define("NDEBUG", .when(configuration: .release)),
  .disableWarning("nullability-extension"),
]
let swiftSources = ["ios", "\(generated)/apple/swift"]
let bridgeSources = ["c++", "\(name)-Swift-Cxx-Bridge.cpp", "\(name)Autolinking.cpp"]

// Bare-host integration for NitroUI. Nitrogen generates the bindings; this manifest owns the targets.
let package = Package(
  name: name,
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [
    .library(name: name, targets: ["\(name)Cxx", name, "\(name)SwiftBridge"]),
    .library(name: "NitroWebRTCSPI", targets: ["NitroWebRTCSPIC", "NitroWebRTCSPI"]),
  ],
  dependencies: [
    .package(path: "../nitro-core"),
    // Pure upstream Chromium WebRTC M159 XCFramework with ABI-stable FrameCryptor v2, FrameTransformer v1 & AudioBridge v1 hooks.
    .package(url: "https://github.com/qusaieilouti99/nitro-ui-webrtc-xcframework.git", exact: "159.8154.2"),
  ],
  targets: [
    .target(
      name: "NitroWebRTCSPIC",
      path: "spi/c",
      publicHeadersPath: "include",
      linkerSettings: [
        .unsafeFlags([
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_spi_version",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_register_frame_cryptor_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_unregister_frame_cryptor_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_resolve_frame_cryptor_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_retain_frame_cryptor_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_release_frame_cryptor_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_register_frame_transformer_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_unregister_frame_transformer_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_resolve_frame_transformer_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_retain_frame_transformer_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_release_frame_transformer_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_register_audio_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_unregister_audio_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_resolve_audio_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_retain_audio_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_release_audio_bridge",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_attach_audio_stage",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_detach_audio_stage",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_audio_stage_count",
          "-Xlinker", "-u", "-Xlinker", "_nitro_webrtc_get_composite_audio_bridge_ptr",
        ]),
      ]
    ),
    .target(
      name: "NitroWebRTCSPI",
      dependencies: [.target(name: "NitroWebRTCSPIC")],
      path: "spi/swift",
      swiftSettings: [
        .swiftLanguageMode(.v5),
        .unsafeFlags(["-strict-concurrency=minimal"]),
      ]
    ),
    .target(
      name: "\(name)Cxx",
      dependencies: nitroDependencies,
      path: "\(generated)/shared/c++",
      exclude: ["include"],
      publicHeadersPath: "include",
      cxxSettings: cxxSettings
    ),
    .target(
      name: "\(name)AppleCxx",
      dependencies: [.target(name: "\(name)Cxx")] + nitroDependencies,
      path: "\(generated)/apple/\(name)AppleCxx",
      cxxSettings: cxxSettings
    ),
    .target(
      name: name,
      dependencies: [
        .target(name: "\(name)AppleCxx"),
        .target(name: "NitroWebRTCSPIC"),
        .target(name: "NitroWebRTCSPI"),
        .product(name: "WebRTC", package: "nitro-ui-webrtc-xcframework"),
      ] + nitroDependencies,
      path: ".",
      exclude: excludes(in: ".", keeping: swiftSources),
      sources: swiftSources,
      cxxSettings: cxxSettings,
      swiftSettings: [
        .swiftLanguageMode(.v5),
        .unsafeFlags(["-strict-concurrency=minimal"]),
        .enableUpcomingFeature("InternalImportsByDefault"),
        .enableUpcomingFeature("MemberImportVisibility"),
        .interoperabilityMode(.Cxx),
        .unsafeFlags(["-Xfrontend", "-clang-header-expose-decls=has-expose-attr-or-stdlib"]),
        .unsafeFlags([
          "-Xfrontend", "-clang-header-expose-module",
          "-Xfrontend", "NitroModules=NitroModules-Swift.h",
        ]),
      ]
    ),
    .target(
      name: "\(name)SwiftBridge",
      dependencies: [.target(name: name), .target(name: "\(name)AppleCxx")] + nitroDependencies,
      path: "\(generated)/apple",
      exclude: excludes(in: "\(generated)/apple", keeping: bridgeSources) + ["c++/include"],
      sources: bridgeSources,
      publicHeadersPath: "c++/include",
      cxxSettings: cxxSettings + [
        .unsafeFlags(["-I${GENERATED_MODULEMAP_DIR}", "-fno-modules"])
      ]
    ),
  ],
  cxxLanguageStandard: .cxx20
)

func excludes(in path: String, keeping sources: [String]) -> [String] {
  var parents: Set<String> = [""]
  for source in sources {
    var components = source.split(separator: "/").dropLast()
    while !components.isEmpty {
      parents.insert(components.joined(separator: "/"))
      components = components.dropLast()
    }
  }
  let root = URL(fileURLWithPath: Context.packageDirectory).appendingPathComponent(path)
  return parents.sorted().flatMap { parent in
    let entries =
      (try? FileManager.default.contentsOfDirectory(
        atPath: root.appendingPathComponent(parent).path)) ?? []
    return entries.sorted().compactMap { entry in
      let entryPath = parent.isEmpty ? entry : "\(parent)/\(entry)"
      return entry.hasPrefix(".") || sources.contains(entryPath) || parents.contains(entryPath)
        ? nil : entryPath
    }
  }
}
