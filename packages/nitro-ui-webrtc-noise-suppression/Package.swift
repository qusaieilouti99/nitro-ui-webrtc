// swift-tools-version: 6.4

import Foundation
import PackageDescription

let name = "NitroWebRTCNoiseSuppression"
let generated = "nitrogen/generated"
let publicHeaders = "\(generated)/apple/c++/include"
let sources = [
  "cpp",
  "\(generated)/shared/c++",
  "\(generated)/apple/c++",
  "\(generated)/apple/\(name)Autolinking.cpp",
]

let deepFilterReleaseVersion = "deepfilternet-0.5.7-dfn3.1"
let deepFilterRemoteUrl =
  "https://github.com/qusaieilouti99/nitro-ui-webrtc/releases/download/\(deepFilterReleaseVersion)/DeepFilterNet.xcframework.zip"
let deepFilterRemoteChecksum =
  "bbb890c9b38064389569586e0f1ef9f032ee7aaacf3398949b31d63d7d3116c2"

let env = ProcessInfo.processInfo.environment
let isDeepFilterDisabled = (env["NITRO_DEEPFILTERNET_DISABLE"] ?? "").trimmingCharacters(
  in: .whitespacesAndNewlines) == "1"
let envDeepFilterPath = env["NITRO_DEEPFILTERNET_XCFRAMEWORK_PATH"]?
  .trimmingCharacters(in: .whitespacesAndNewlines)
let localRelativeXcframework = "apple/DeepFilterNet.xcframework"
let localFullXcframework = URL(fileURLWithPath: Context.packageDirectory)
  .appendingPathComponent(localRelativeXcframework).path

var targetDependencies: [Target.Dependency] = [
  .product(name: "NitroModules", package: "nitro-core"),
  .product(name: "NitroWebRTCSPI", package: "app-nitrowebrtc"),
]
var cxxSettings: [CXXSetting] = [
  .define("DEBUG", .when(configuration: .debug)),
  .define("NDEBUG", .when(configuration: .release)),
  .disableWarning("nullability-extension"),
  .headerSearchPath("cpp/include"),
  .headerSearchPath("\(generated)/shared/c++/include"),
]
var packageTargets: [Target] = []

if !isDeepFilterDisabled {
  if let envPath = envDeepFilterPath, !envPath.isEmpty,
     FileManager.default.fileExists(atPath: envPath) {
    packageTargets.append(.binaryTarget(name: "DeepFilterNet", path: envPath))
  } else if FileManager.default.fileExists(atPath: localFullXcframework) {
    packageTargets.append(.binaryTarget(name: "DeepFilterNet", path: localRelativeXcframework))
  } else {
    packageTargets.append(
      .binaryTarget(
        name: "DeepFilterNet",
        url: deepFilterRemoteUrl,
        checksum: deepFilterRemoteChecksum
      )
    )
  }
  targetDependencies.append(.target(name: "DeepFilterNet", condition: .when(platforms: [.iOS])))
  cxxSettings.append(.define("NITRO_NS_USE_DEEPFILTERNET", to: "1", .when(platforms: [.iOS])))
}

packageTargets.append(
  .target(
    name: name,
    dependencies: targetDependencies,
    path: ".",
    exclude: excludes(keeping: sources) + ["\(publicHeaders)/module.modulemap"],
    sources: sources,
    publicHeadersPath: publicHeaders,
    cxxSettings: cxxSettings
  )
)

let package = Package(
  name: name,
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [.library(name: name, targets: [name])],
  dependencies: [
    .package(path: "../nitro-core"),
    .package(path: "../app-nitrowebrtc"),
  ],
  targets: packageTargets,
  cxxLanguageStandard: .cxx20
)

func excludes(keeping sources: [String]) -> [String] {
  var parents: Set<String> = [""]
  for source in sources {
    var components = source.split(separator: "/").dropLast()
    while !components.isEmpty {
      parents.insert(components.joined(separator: "/"))
      components = components.dropLast()
    }
  }
  let root = URL(fileURLWithPath: Context.packageDirectory)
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
