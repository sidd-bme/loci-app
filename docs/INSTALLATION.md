# Install Loci

## macOS (Apple silicon, beta 3)

**Beta 3 (build 96) requires an Apple silicon Mac with macOS 14 or later.** The ZIP is 462,339,195 bytes (about 462 MB). The app uses an ad-hoc signature and is unnotarized.

1. Download [`Loci-0.2.0-beta.3-darwin-arm64.zip`](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/Loci-0.2.0-beta.3-darwin-arm64.zip) and [`SHA256SUMS.txt`](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/SHA256SUMS.txt) from the [beta 3 release](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.3).
2. In Terminal, open the folder containing the ZIP and run the following command.

   ```sh
   shasum -a 256 Loci-0.2.0-beta.3-darwin-arm64.zip
   ```

   The result should match the ZIP entry in `SHA256SUMS.txt` and the digest below. If it differs, discard that copy and download the archive again.

   ```text
   2e7159e04d42fa24dc2861ec47b5846026963ad463c909958c68c13e78da3d32
   ```

3. Unzip the verified archive, move `Loci.app` to **Applications** and open it.
4. If macOS blocks the verified app, go to **System Settings → Privacy & Security**, choose **Open Anyway** for Loci and confirm. On a managed Mac, your administrator may need to approve it. [Apple’s instructions](https://support.apple.com/en-us/102445)

## Mac Preview (build 99)

Beta 3 is the recommended download. To try the grouped tools and new model workflows, use this optional Preview on a **copy** of your study. It requires Apple silicon and macOS 14 or later. The app is ad-hoc signed and unnotarized. Apple has not verified the publisher.

1. Download [the Preview ZIP](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/Loci-0.2.0-beta.4-darwin-arm64.zip) (468,417,758 bytes) and its [checksums](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.4/SHA256SUMS.txt). Keep the beta 3 app in its existing folder.
2. Run the command below from the download folder. Compare the result with both the published checksum file and the digest shown here. Discard the ZIP if they differ.

   ```sh
   shasum -a 256 Loci-0.2.0-beta.4-darwin-arm64.zip
   ```

   ```text
   66e4412c318e6b5c1c55997687eba78bb0a1e4421b733876f48149b4843cc08d
   ```

3. Extract the ZIP into a separate folder. Close the previous version before opening the Preview. Review [Apple’s guidance](https://support.apple.com/en-us/102445) and your institution’s policy if macOS blocks it. To return to beta 3, close the Preview and reopen the original study in your previous app.

[Preview notes and verification files](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.4)

## Windows x64 (alpha, unsigned)

**Windows x64 alpha** is an unsigned per-user Squirrel.Windows installer (`496,933,376` bytes, about 474 MB). Because it is unsigned, Windows may show an unknown-publisher warning. On organization-managed PCs, your IT team may need to approve it.

1. Download [`Loci-0.2.0-beta.3-win32-x64-alpha-Setup.exe`](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/Loci-0.2.0-beta.3-win32-x64-alpha-Setup.exe) and [`SHA256SUMS.txt`](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.3/SHA256SUMS.txt) from the [beta 3 release](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.3).
2. In PowerShell, verify the SHA-256 checksum before running the installer:

   ```powershell
   Get-FileHash -Algorithm SHA256 .\Loci-0.2.0-beta.3-win32-x64-alpha-Setup.exe
   ```

   Confirm it matches `SHA256SUMS.txt` and the digest below (discard and re-download if it differs):

   ```text
   cd884c81e0eb7065724525699de6f19b16a2a300d7e3e5bbad002b9e5f816b88
   ```

3. Run the verified installer from your normal user account (no administrator installation required). Loci installs under `%LOCALAPPDATA%\Loci` and adds a Start Menu entry.
4. To uninstall later, use **Windows Settings → Apps → Installed apps → Loci → Uninstall**.

**Updating from build 96.** This Windows alpha predates in-app update checks.
Look for a newer Windows installer on the [release page](https://github.com/sidd-bme/loci-app/releases).
Before changing versions, save your work, close Loci and back up the whole
`.loci-study` folder. Keep the original images and any separate model files.
Verify the new installer against the checksum published for that version and
open a copy of the study first. If you need to go back, uninstall the newer
app, reinstall the verified earlier version and open your untouched backup.

This alpha includes PyTorch `2.13.0+cpu` and was verified in hosted Windows Server 2025 CI (it has not undergone physical Windows laptop QA and does not claim full parity with macOS-only optional model runtimes or directory-based conversions). Corresponding OpenSlide 4.0.1.2 source (`openslide_bin-4.0.1.2.tar.gz`) is published on the same release.

## Your first study

Choose **Try a synthetic example** on the opening screen. You can use the practice image, classical methods and measurements offline without a model checkpoint. Use **Save study…** to return to your work. [First study walkthrough](workflows/FIRST_STUDY.md)

## Set up a model

Open **File → Model Zoo…**, choose a profile and read the input and setup instructions. Browsing the directory does not start a model download. The Mac app offers these routes:

- For **µSAM** or **InstanSeg**, choose the profile’s checkpoint download or select the verified original file on disk. For **StarDist 2D**, **Tapenade**, **Spotiflow** and **PlantSeg**, review the optional CPU setup from the model panel. StarDist 2D and Tapenade share one environment and each uses its own checkpoint.
- For **Cellpose**, the Mac app includes the pinned 4.2.1.1 runtime. Go to **Analyze → Segment & measure**, select **Cellpose-SAM** or **Cellpose-SAM v2**, then choose **Download verified checkpoint** or **Import checkpoint…**. Each profile needs its own approximately 1.23 GB file (`cpsam` or `cpsam_v2`). [Cellpose compatibility and rights](CELLPOSE_COMPATIBILITY.md)
- **PUMA** requires previously converted weights and their matching conversion receipt. **MindGrab** uses a separately obtained Apple silicon executable archive.

**Beta 3** imports results from Mesmer, N2V2, CARE Planaria and OrganoidTracker. Generate those results in the publisher’s software first. For example, CARE Planaria can use the CSBDeep Fiji plugin.

**Mac Preview** runs CARE Planaria restoration and OrganoidTracker nuclear position detection locally after setup. Import lineage graphs separately. Mesmer and N2V2 still require external results. See the [Model Zoo guide](MODEL_LIBRARY.md) for platform support and setup, including optional runtimes for source installations.

**F1** opens the user manual inside Loci. The [CLI guide](CLI.md) covers terminal workflows. Linux, Windows ARM and Intel Mac installers are unavailable. [Release status](RELEASE_STATUS.md)
