// swift-tools-version: 6.4

import Foundation
import PackageDescription

let name = "NitroWebRTCE2EE"
let generated = "nitrogen/generated"
let publicHeaders = "\(generated)/apple/c++/include"
let sources = [
  "cpp",
  "\(generated)/shared/c++",
  "\(generated)/apple/c++",
  "\(generated)/apple/\(name)Autolinking.cpp",
]

let package = Package(
  name: name,
  platforms: [.iOS(.v16), .macOS(.v13)],
  products: [.library(name: name, targets: [name, "\(name)Crypto"])],
  dependencies: [
    .package(path: "../nitro-core"),
    .package(path: "../app-nitrowebrtc"),
  ],
  targets: [
    .target(
      name: "\(name)Crypto",
      path: "apple",
      sources: ["SFrameAppleCrypto.swift"],
      linkerSettings: [
        .linkedFramework("CryptoKit"),
      ]
    ),
    .target(
      name: name,
      dependencies: [
        .target(name: "\(name)Crypto"),
        .product(name: "NitroModules", package: "nitro-core"),
        .product(name: "NitroWebRTCSPI", package: "app-nitrowebrtc"),
      ],
      path: ".",
      exclude: excludes(keeping: sources) + ["\(publicHeaders)/module.modulemap"],
      sources: sources,
      publicHeadersPath: publicHeaders,
      cxxSettings: [
        .define("DEBUG", .when(configuration: .debug)),
        .define("NDEBUG", .when(configuration: .release)),
        .disableWarning("nullability-extension"),
        .headerSearchPath("cpp/include"),
        .headerSearchPath("\(generated)/shared/c++/include"),
      ]
    ),
  ],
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
