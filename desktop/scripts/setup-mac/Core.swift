import CryptoKit
import Darwin
import Foundation

let productID = "science.loci.desktop"
let payloadPath = "Contents/Helpers/Loci.app"
let launchArguments = ["--loci-setup"]
let files = FileManager.default

struct SetupError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

func require(_ condition: Bool, _ message: String) throws {
    if !condition { throw SetupError(message) }
}

func run(_ executable: String, _ arguments: [String]) throws {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    try process.run()
    process.waitUntilExit()
    try require(process.terminationReason == .exit && process.terminationStatus == 0,
                "\(URL(fileURLWithPath: executable).lastPathComponent) failed. Check the original build.")
}

func verifySignature(_ app: URL) throws {
    try run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path])
}

func metadata(_ url: URL) throws -> stat? {
    var result = stat()
    if lstat(url.path, &result) == 0 { return result }
    if errno == ENOENT { return nil }
    throw SetupError("Can’t inspect \(url.path). Check folder permissions.")
}

// Bind the directory name to a live descriptor, including every ancestor.
final class Folder: Sendable {
    let url: URL
    let fd: Int32

    init(_ url: URL) throws {
        self.url = url
        fd = open(url.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW_ANY | O_CLOEXEC)
        try require(fd >= 0, "Choose an accessible local folder without symbolic links.\n\(url.path)")
    }

    deinit { if fd >= 0 { close(fd) } }

    func matches(at path: URL? = nil) -> Bool {
        guard let other = try? Folder(path ?? url) else { return false }
        var first = stat(), second = stat()
        return fstat(fd, &first) == 0 && fstat(other.fd, &second) == 0 &&
            first.st_dev == second.st_dev && first.st_ino == second.st_ino
    }
}

struct Identity: Equatable {
    let sha256: String
    let bytes: Int64
}

// Hash a framed, ordered tree, including empty directories, executable bits and
// literal link targets. Frameworks and the frozen worker need relative symlinks.
func identity(_ app: URL) throws -> Identity {
    let root = try Folder(app)
    let invalid = "The Loci bundle is incomplete, unsafe or changed during verification."
    var hash = SHA256()
    var bytes: Int64 = 0
    var links = [String: String]()
    var entries = Set<String>()
    var directories = Set<String>()

    func field(_ text: String) {
        hash.update(data: Data("\(text.utf8.count):\(text)".utf8))
    }

    func visit(_ folder: URL, prefix: String) throws {
        let names = try files.contentsOfDirectory(atPath: folder.path)
        for name in names.sorted(by: { $0.utf8.lexicographicallyPrecedes($1.utf8) }) {
            let path = prefix + name
            let item = folder.appendingPathComponent(name, isDirectory: false)
            guard let info = try metadata(item), entries.insert(path).inserted else {
                throw SetupError(invalid)
            }
            field(path)
            switch info.st_mode & S_IFMT {
            case S_IFDIR:
                field("directory")
                directories.insert(path)
                try visit(item, prefix: path + "/")
            case S_IFLNK:
                let target = try files.destinationOfSymbolicLink(atPath: item.path)
                field("link")
                field(target)
                links[path] = target
            case S_IFREG:
                try require(info.st_nlink == 1 && info.st_mode & 0o6000 == 0, invalid)
                let fd = open(item.path, O_RDONLY | O_NOFOLLOW_ANY | O_NONBLOCK | O_CLOEXEC)
                try require(fd >= 0, invalid)
                let file = FileHandle(fileDescriptor: fd)
                defer { try? file.close() }
                var opened = stat()
                try require(fstat(fd, &opened) == 0 && opened.st_dev == info.st_dev &&
                            opened.st_ino == info.st_ino, invalid)
                field("file-\(info.st_mode & 0o111)")
                field(String(info.st_size))
                var count: Int64 = 0
                while let data = try file.read(upToCount: 1024 * 1024), !data.isEmpty {
                    count += Int64(data.count)
                    try require(count <= info.st_size, invalid)
                    hash.update(data: data)
                }
                try require(count == info.st_size, invalid)
                bytes += count
            default:
                throw SetupError(invalid)
            }
        }
    }

    try visit(app, prefix: "")
    // Resolve using only the inventoried entries. Even intermediate links
    // followed by ".." must stay inside. Never open an external target.
    for path in links.keys {
        var pending = Array(path.split(separator: "/").reversed())
        var resolved = [Substring]()
        var hops = 0
        while let component = pending.popLast() {
            if component == "." { continue }
            if component == ".." {
                try require(resolved.popLast() != nil, invalid)
                continue
            }
            resolved.append(component)
            let current = resolved.joined(separator: "/")
            try require(entries.contains(current), invalid)
            if let target = links[current] {
                hops += 1
                try require(hops <= 32 && !target.hasPrefix("/"), invalid)
                resolved.removeLast()
                pending.append(contentsOf: target.split(separator: "/").reversed())
            } else if !pending.isEmpty {
                try require(directories.contains(current), invalid)
            }
        }
        try require(!resolved.isEmpty, invalid)
    }
    try require(root.matches(), invalid)
    return Identity(sha256: hash.finalize().map { String(format: "%02x", $0) }.joined(), bytes: bytes)
}

func verify(_ app: URL, _ expected: Identity) throws {
    try require(try identity(app) == expected,
                "This copy of Loci doesn’t match the installer. Existing apps won’t be replaced. Choose another folder or use the original installer.")
    try verifySignature(app)
}

// Build and install both publish a single fresh entry on the same filesystem.
// A concurrent creator (even a dangling link or empty folder) always wins.
func publish(_ destination: URL, prepare: (URL) throws -> Folder) throws {
    let parent = try Folder(destination.deletingLastPathComponent())
    let busy = "This location is in use or has changed. Choose another folder and try again."
    try require(!parent.url.pathComponents.contains { $0.lowercased().hasSuffix(".app") },
                "Choose a folder outside any application.")
    var info = stat()
    try require(fstat(parent.fd, &info) == 0 && info.st_uid == geteuid() && info.st_mode & 0o022 == 0,
                "Choose a private folder you own, such as Applications in your home folder.")
    try require(flock(parent.fd, LOCK_EX | LOCK_NB) == 0, busy)
    try require(try metadata(destination) == nil, busy)
    let name = ".loci-setup-" + UUID().uuidString
    try require(mkdirat(parent.fd, name, 0o700) == 0,
                "Can’t create a temporary folder. Check free space and write permission.")
    let stage = try Folder(parent.url.appendingPathComponent(name))
    defer {
        if parent.matches() && stage.matches() {
            try? files.removeItem(at: stage.url)
        }
    }
    let item = stage.url.appendingPathComponent(destination.lastPathComponent)
    let prepared = try prepare(item)
    try require(parent.matches() && stage.matches() && prepared.matches(at: item), busy)
    try require(renameatx_np(stage.fd, item.lastPathComponent, parent.fd,
                             destination.lastPathComponent, UInt32(RENAME_EXCL)) == 0, busy)
    try require(parent.matches() && prepared.matches(at: destination), busy)
}

func install(from installer: URL, to folder: URL, expected: Identity, existing: Bool) throws -> Folder {
    let payload = installer.appendingPathComponent(payloadPath)
    let destination = folder.appendingPathComponent("Loci.app")
    try verify(payload, expected)
    try verifySignature(installer)
    try require(!folder.pathComponents.contains { $0.lowercased().hasSuffix(".app") },
                "Choose a folder outside any application.")
    if !existing {
        let home = files.homeDirectoryForCurrentUser
        if folder == home.appendingPathComponent("Applications"), try metadata(folder) == nil {
            let user = try Folder(home)
            try require(mkdirat(user.fd, "Applications", 0o755) == 0 && user.matches(),
                        "Can’t create Applications. Choose another folder.")
        }
        try publish(destination) { staged in
            try files.copyItem(at: payload, to: staged)
            let copy = try Folder(staged)
            try verify(staged, expected)
            return copy
        }
    }
    // Recheck the final path even for an existing installation. No fallback
    // by bundle identifier, and no repair or removal of an unexpected copy.
    let installed = try Folder(destination)
    try verify(destination, expected)
    try require(installed.matches(), "The installed app moved during verification.")
    return installed
}
