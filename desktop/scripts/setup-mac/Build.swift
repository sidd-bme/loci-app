import Foundation

@main
struct Build {
    static func main() {
        do { try build() }
        catch {
            FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }

    static func build() throws {
        let args = CommandLine.arguments.map { URL(fileURLWithPath: $0).absoluteURL }
        let source = args[1], scratch = args[2], app = args[3], output = args[4]
        let invalid = "Supply the verified Apple silicon Loci.app core build."
        try require(app.lastPathComponent == "Loci.app", invalid)
        try require(output.pathExtension.lowercased() != "app" && (try metadata(output)) == nil,
                    "Use a new output directory. Setup creates Loci Setup.app inside it.")
        let expected = try identity(app)
        try verifySignature(app)
        let plist = try PropertyListSerialization.propertyList(
            from: Data(contentsOf: app.appendingPathComponent("Contents/Info.plist")),
            format: nil) as? [String: Any]
        guard plist?["CFBundleIdentifier"] as? String == productID,
              plist?["CFBundleExecutable"] as? String == "Loci",
              plist?["CFBundlePackageType"] as? String == "APPL",
              let version = plist?["CFBundleShortVersionString"] as? String,
              let build = plist?["CFBundleVersion"] as? String else { throw SetupError(invalid) }
        let resources = app.appendingPathComponent("Contents/Resources")
        let worker = resources.appendingPathComponent("loci-engine")
        let asar = try metadata(resources.appendingPathComponent("app.asar"))
        try require(asar.map { $0.st_mode & S_IFMT == S_IFREG && $0.st_size > 0 } == true, invalid)
        // The packaging owner verifies the frozen profile. Also catch a
        // common operator error before copying a full development bundle.
        try require(try metadata(worker.appendingPathComponent("_internal/torch")) == nil,
                    "The supplied worker contains Torch. Select the verified core build.")
        for executable in [app.appendingPathComponent("Contents/MacOS/Loci"),
                           worker.appendingPathComponent("loci-engine")] {
            try require(try metadata(executable).map { $0.st_mode & S_IFMT == S_IFREG } == true &&
                        files.isExecutableFile(atPath: executable.path), invalid)
            try run("/usr/bin/lipo", [executable.path, "-verify_arch", "arm64"])
        }

        // Compile the pin into the executable. A replacement payload and a
        // rewritten manifest cannot redefine the expected identity at runtime.
        let pin = scratch.appendingPathComponent("Pin.swift")
        try "let pinned = Identity(sha256: \"\(expected.sha256)\", bytes: \(expected.bytes))\n"
            .write(to: pin, atomically: false, encoding: .utf8)
        let launcher = scratch.appendingPathComponent("LociSetup")
        try run("/usr/bin/swiftc", [
            "-j", "1", "-O", "-whole-module-optimization", "-target", "arm64-apple-macos13.0",
            source.appendingPathComponent("Core.swift").path,
            source.appendingPathComponent("Setup.swift").path, pin.path, "-o", launcher.path
        ])

        try publish(output) { directory in
            let setup = directory.appendingPathComponent("Loci Setup.app")
            let contents = setup.appendingPathComponent("Contents")
            for name in ["MacOS", "Helpers", "Resources"] {
                try files.createDirectory(at: contents.appendingPathComponent(name), withIntermediateDirectories: true)
            }
            let prepared = try Folder(directory)
            try files.copyItem(at: launcher, to: contents.appendingPathComponent("MacOS/LociSetup"))
            try files.copyItem(at: source.appendingPathComponent("../../assets/Loci.icns"),
                               to: contents.appendingPathComponent("Resources/Loci.icns"))
            let info = [
                "CFBundleIdentifier": "science.loci.setup", "CFBundleName": "Loci Setup",
                "CFBundleExecutable": "LociSetup", "CFBundlePackageType": "APPL",
                "CFBundleIconFile": "Loci.icns", "LSMinimumSystemVersion": "13.0",
                "CFBundleShortVersionString": version, "CFBundleVersion": build,
                "LociCoreSHA256": expected.sha256
            ]
            try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
                .write(to: contents.appendingPathComponent("Info.plist"), options: .withoutOverwriting)
            let payload = setup.appendingPathComponent(payloadPath)
            try files.copyItem(at: app, to: payload)
            // Sign the wrapper only. Never re-sign the nested application.
            try run("/usr/bin/codesign", ["--force", "--sign", "-", "--timestamp=none", setup.path])
            try verifySignature(setup)
            try verify(payload, expected)
            return prepared
        }
        print("\(output.path)/Loci Setup.app\nCore SHA-256 \(expected.sha256) (\(expected.bytes) bytes)")
    }
}
