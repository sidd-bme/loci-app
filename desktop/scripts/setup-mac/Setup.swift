import AppKit

@main
@MainActor
struct Setup {
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        Task { @MainActor in
            app.activate(ignoringOtherApps: true)
            await chooseDestination()
            app.terminate(nil)
        }
        app.run()
    }

    static func chooseDestination() async {
        let home = files.homeDirectoryForCurrentUser
        let suggested = home.appendingPathComponent("Applications")
        let installer = Bundle.main.bundleURL
        var folder = suggested
        while true {
            let target = folder.appendingPathComponent("Loci.app")
            let existing = (try? metadata(target)) != nil
            let alert = NSAlert()
            let size = ByteCountFormatter.string(fromByteCount: pinned.bytes, countStyle: .file)
            alert.messageText = existing ? "Check the Loci app in this folder?" : "Install Loci on this Mac?"
            let action = existing
                ? "Setup will open this copy only if it matches the included build. It won’t replace any files."
                : "Setup will copy the core app (\(size)) here and check it before opening."
            alert.informativeText = "\(target.path)\n\n\(action) You can choose optional features or skip them in Loci."
            alert.addButton(withTitle: existing ? "Verify and Open" : "Install and Open")
            alert.addButton(withTitle: "Choose Folder…")
            alert.addButton(withTitle: "Cancel").keyEquivalent = "\u{1b}"
            switch alert.runModal() {
            case .alertFirstButtonReturn:
                do {
                    try checkRunning()
                    let progress = NSAlert()
                    progress.messageText = existing ? "Checking Loci…" : "Installing Loci…"
                    progress.informativeText = "Verifying the app and its signature."
                    let bar = NSProgressIndicator(frame: NSRect(x: 0, y: 0, width: 260, height: 16))
                    bar.startAnimation(nil)
                    progress.accessoryView = bar
                    progress.addButton(withTitle: "Please Wait").isEnabled = false
                    progress.layout()
                    progress.window.center()
                    progress.window.makeKeyAndOrderFront(nil)
                    defer { progress.window.orderOut(nil) }
                    let chosen = folder
                    let installed = try await Task.detached {
                        try install(from: installer, to: chosen, expected: pinned, existing: existing)
                    }.value
                    try checkRunning()
                    let config = NSWorkspace.OpenConfiguration()
                    config.arguments = launchArguments
                    config.createsNewApplicationInstance = true
                    try require(installed.matches(), "The selected app moved. Check the folder and try again.")
                    let launched = try await NSWorkspace.shared.openApplication(at: installed.url, configuration: config)
                    try require(launched.bundleURL?.standardizedFileURL.path == installed.url.standardizedFileURL.path &&
                                installed.matches(),
                                "macOS did not confirm the selected copy of Loci.")
                    return
                } catch {
                    let problem = NSAlert()
                    problem.messageText = "Setup couldn’t open Loci"
                    problem.informativeText = error.localizedDescription
                    problem.runModal()
                }
            case .alertSecondButtonReturn:
                let picker = NSOpenPanel()
                picker.canChooseDirectories = true
                picker.canChooseFiles = false
                picker.canCreateDirectories = true
                picker.resolvesAliases = false
                picker.prompt = "Choose Folder"
                picker.directoryURL = home
                if picker.runModal() == .OK, let selected = picker.url { folder = selected }
            default:
                return
            }
        }
    }

    static func checkRunning() throws {
        try require(NSRunningApplication.runningApplications(withBundleIdentifier: productID).isEmpty,
                    "Quit Loci, then try again so setup can open the selected app.")
    }
}
