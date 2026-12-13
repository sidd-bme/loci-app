import Foundation

@main
struct Test {
    static func reject<T>(_ name: String, _ attempt: () throws -> T) throws {
        do { _ = try attempt() }
        catch {
            print("PASS rejected \(name)")
            return
        }
        throw SetupError("Unexpectedly accepted \(name)")
    }

    static func main() {
        do { try exercise() }
        catch {
            FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
            exit(1)
        }
    }

    static func exercise() throws {
        let root = URL(fileURLWithPath: files.currentDirectoryPath)
        func child(_ path: String) -> URL { root.appendingPathComponent(path) }
        func create(_ url: URL) throws {
            try files.createDirectory(at: url, withIntermediateDirectories: false)
        }
        let input = child("Loci.app")
        let expected = try identity(input)
        let setup = child("first build/Loci Setup.app")
        let other = child("second build/Loci Setup.app")
        let payload = setup.appendingPathComponent(payloadPath)
        let folder = child("My Apps")
        let target = folder.appendingPathComponent("Loci.app")
        let data = target.appendingPathComponent("Contents/Resources/app.asar")
        func place(existing: Bool = true) throws -> URL {
            try install(from: setup, to: folder, expected: expected, existing: existing).url
        }

        try require(try identity(setup) == identity(other), "Non-deterministic wrapper")
        try require(try identity(payload) == expected, "Payload mismatch")
        try require(launchArguments == ["--loci-setup"], "Wrong launch arguments")
        try create(folder)
        try reject("vanished app after verification was selected") { try place() }
        try require(try place(existing: false).path == target.path, "Wrong installation path")
        try reject("unexpected app after installation was selected") { try place(existing: false) }
        let original = try metadata(target)?.st_ino
        try require(try metadata(place())?.st_ino == original && original != nil, "Replaced identical app")
        print("PASS deterministic wrapper, exact installation, existing app reuse and setup arguments")

        try Data("different".utf8).write(to: data)
        try reject("damaged app") { try place() }
        try run("/usr/bin/codesign", ["--force", "--sign", "-", target.path])
        try verifySignature(target)
        try reject("validly re-signed, different app") { try place() }
        try require(try Data(contentsOf: data) == Data("different".utf8), "Overwrote existing app")
        try files.moveItem(at: target, to: child("other.app"))
        try files.createSymbolicLink(at: target, withDestinationURL: input)
        try reject("linked installation") { try place() }
        try files.removeItem(at: target)
        try files.createSymbolicLink(at: target, withDestinationURL: child("missing"))
        try reject("dangling installation") { try place() }
        try files.removeItem(at: target)
        try files.createSymbolicLink(at: child("alias"), withDestinationURL: folder)
        try reject("linked parent") { try install(from: setup, to: child("alias"), expected: expected, existing: false) }
        try reject("installation inside installer") {
            try install(from: setup, to: setup.appendingPathComponent("Contents/Helpers"), expected: expected, existing: true)
        }
        try reject("occupied build output") { try publish(child("first build")) { try Folder($0) } }
        try reject("concurrent writer") {
            try publish(target) { staged in
                try create(staged)
                try publish(target) { try create($0); return try Folder($0) }
                return try Folder(staged)
            }
        }
        try require(try metadata(target) == nil, "Leaked a partial app")
        try reject("late destination creation") {
            try publish(target) { staged in
                try create(staged)
                try create(target)
                return try Folder(staged)
            }
        }
        try require(try files.contentsOfDirectory(atPath: folder.path) == ["Loci.app"], "Leaked staging")
        try files.removeItem(at: target)
        try reject("staging failure") {
            try publish(target) { staged in
                try create(staged)
                throw SetupError("Simulated copy failure")
            }
        }
        try reject("replaced staged app") {
            try publish(target) { staged in
                try create(staged)
                let held = try Folder(staged)
                try files.moveItem(at: staged, to: child("moved"))
                try create(staged)
                return held
            }
        }
        try require(try files.contentsOfDirectory(atPath: folder.path).isEmpty, "Leaked partial copy")

        let extra = payload.appendingPathComponent("extra")
        for link in ["../Loci.app/Contents", "/private/tmp", "missing", "extra"] {
            try files.createSymbolicLink(atPath: extra.path, withDestinationPath: link)
            try reject("unsafe link \(link)") { try identity(payload) }
            try files.removeItem(at: extra)
        }
        try files.linkItem(at: payload.appendingPathComponent("Contents/Resources/app.asar"), to: extra)
        try reject("hard link") { try identity(payload) }
        try files.removeItem(at: extra)
        try Data("changed".utf8).write(to: setup.appendingPathComponent("Contents/Resources/Loci.icns"))
        try reject("bad installer signature") { try place(existing: false) }
        try Data("new payload".utf8).write(to: payload.appendingPathComponent("Contents/Resources/app.asar"))
        for app in [payload, setup] {
            try run("/usr/bin/codesign", ["--force", "--sign", "-", app.path])
        }
        try verifySignature(setup)
        try reject("re-signed replacement payload and wrapper") { try place(existing: false) }
        try require(try identity(input) == expected, "Source changed")
        try require(try metadata(target) == nil, "Invalid installer wrote an app")
        print("PASS no launch, no source change and no partial app")
    }
}
