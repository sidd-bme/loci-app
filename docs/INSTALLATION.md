# Install Loci

## Windows x64 (Microsoft Store, 1.0.177.0)

**Loci Imaging `1.0.177.0` (Store ID `9N9HLLK187WN`, released 29 December 2026)** is the recommended Store-signed package for 64-bit Windows on Intel or AMD processors.

1. Open [Loci Imaging on the Microsoft Store](https://apps.microsoft.com/detail/9N9HLLK187WN) and select **Install**.
2. Microsoft Store handles updates for Store installations, and you can check for updates in the Store.
3. Save `.loci-study` directories and exports on a local NTFS drive rather than across Windows directory junctions or unstable network shares.
4. Before uninstalling or moving machines, back up your `.loci-study` folders and original images. To remove the app, choose **Settings → Apps → Installed apps → Loci Imaging → Uninstall**. App-managed caches, runtimes, or files stored in Windows package locations may be removed when uninstalling.

Store version `1.0.177.0` lists 91 Model Zoo choices across 45 groups (weights download separately on explicit request, and platform runtimes vary). It lets you browse fields directly in supported Leica LIF (scalar 8-/16-bit LIF v2 planar) and directly covered Zeiss CZI scenes without free mosaic assembly, while ND2 and other supported vendor variants remain available through optional Bio-Formats conversion (separate Java JDK 11+ and pinned Bio-Formats `8.5.0` JAR). For PCs without the Microsoft Store, use the [Windows x64 standalone beta 5 installer](#windows-x64-beta-5-unsigned) below.

## Mac Preview (build 177)

**Beta 6 runs on Apple silicon with macOS 14 or later.** This is a development preview with an ad hoc signature. Apple has not notarized it or verified the publisher. Keep your earlier app and original study together, then try this version on a **copy** of the study.

1. Download [the Mac ZIP](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/Loci-0.2.0-beta.6-darwin-arm64.zip) (492,229,249 bytes) and [SHA256SUMS.txt](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.6/SHA256SUMS.txt) from the [beta 6 release](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.6).
2. In Terminal, run the following command in the download folder.

   ```sh
   shasum -a 256 Loci-0.2.0-beta.6-darwin-arm64.zip
   ```

   Compare the result with both the published checksum and the digest below. Discard the download if they differ.

   ```text
   7f6a4e2af36bfdaddc337fdfb8f33759e0cf8c039272cee222fbb0e15f1be853
   ```

3. Extract the ZIP into a separate folder and quit any earlier version before opening Loci. If macOS blocks it, review [Apple’s guidance](https://support.apple.com/en-us/102445) and your institution’s policy. A checksum confirms the file matches the release. It cannot verify a publisher.
4. Start with **Try a synthetic example** or open a study copy. To go back, quit the preview and open the original study in your previous version.

Build 177 adds direct field selection for supported Leica LIF and Zeiss CZI data, alongside emission profiles for supported Leica scans. Browse 91 Model Zoo choices in 45 groups. Model weights are separate, and availability depends on the platform, runtime and licence. See the [model guide](MODEL_LIBRARY.md) and [verification record](RELEASE_STATUS.md#mac-preview--build-177).

## macOS (Apple silicon, beta 3)

This earlier release remains available for reproducibility. **Beta 3 (build 96) requires an Apple silicon Mac with macOS 14 or later.** The ZIP is 462,339,195 bytes (about 462 MB). The app uses an ad-hoc signature and is unnotarized.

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

Build 99 is an earlier Preview. Open a **copy** of your study. It requires Apple silicon and macOS 14 or later. The app is ad-hoc signed and unnotarized. Apple has not verified the publisher.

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

## Windows x64 (beta 5, unsigned)

**Build 116** is a per-user installer for 64-bit Windows on Intel or AMD processors. It is unsigned. Windows may show an unknown-publisher warning. If your institution requires signed software, ask your IT team to review the package.

**Updating from build 96?** Download this version manually. Save your work, close Loci and back up each complete `.loci-study` folder. Keep the original images and any model files. Open a copy of your study first.

1. Download [`Loci-0.2.0-beta.5-win32-x64-Setup.exe`](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/Loci-0.2.0-beta.5-win32-x64-Setup.exe) (505,633,792 bytes, about 506 MB) and [`SHA256SUMS.txt`](https://github.com/sidd-bme/loci-app/releases/download/v0.2.0-beta.5/SHA256SUMS.txt) from the [Windows release](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.5).
2. In PowerShell, run this command in the download folder.

   ```powershell
   Get-FileHash -Algorithm SHA256 .\Loci-0.2.0-beta.5-win32-x64-Setup.exe
   ```

   Compare the entire hash with the installer entry in `SHA256SUMS.txt` and the value below. If it differs, discard that download.

   ```text
   e7592c468f98eb0c02632e7ad7ecacd0e44a8488104f23ede4da3cb6c0d6770c
   ```

3. Run the verified installer from your usual Windows account. Loci installs under `%LOCALAPPDATA%\Loci` and adds a Start menu entry. Use a local NTFS drive for studies and exports.
4. To remove Loci, choose **Settings → Apps → Installed apps → Loci → Uninstall**. To return to the [earlier alpha](https://github.com/sidd-bme/loci-app/releases/tag/v0.2.0-beta.3), verify and reinstall that version and open your untouched backup.

Cellpose runs on CPU by default. [NVIDIA acceleration](MODEL_LIBRARY.md#nvidia-setup-on-windows-x64) is optional for supported workflows. The [release record](RELEASE_STATUS.md#windows-x64-beta-5--build-116) includes checks, dependency licences and corresponding source.

## Your first study

Choose **Try a synthetic example** on the opening screen. You can use the practice image, classical methods and measurements offline without a model checkpoint. Use **Save study…** to return to your work. [First study walkthrough](workflows/FIRST_STUDY.md)

## Set up a model

Open **File → Model Zoo…**, choose a profile and read the input and setup instructions. Browsing the directory does not start a model download. On Windows build 116 or a supported Mac, use the following options.

- For **µSAM** or **InstanSeg**, choose the profile’s checkpoint download or select the verified original file on disk. For **StarDist 2D**, **Tapenade**, **Spotiflow** and **PlantSeg**, review the optional CPU setup from the model panel. StarDist 2D and Tapenade share one environment and each uses its own checkpoint.
- For **Cellpose**, the app includes the pinned 4.2.1.1 runtime. Go to **Analyze → Segment & measure**, select **Cellpose-SAM** or **Cellpose-SAM v2**, then choose **Download verified checkpoint** or **Import checkpoint…**. Each profile needs its own approximately 1.23 GB file (`cpsam` or `cpsam_v2`). [Cellpose compatibility and rights](CELLPOSE_COMPATIBILITY.md)
- **PUMA** on Windows build 116 can prepare the publisher’s original `checkpoints.zip` directly. You can also import converted weights with their matching receipt. For **MindGrab**, use the [BrainChop archive for your platform](MODEL_LIBRARY.md#mindgrab-brain-extraction) and processor.

**Beta 3** imports results from Mesmer, N2V2, CARE Planaria and OrganoidTracker. Generate those results in the publisher’s software first. For example, CARE Planaria can use the CSBDeep Fiji plugin.

**Windows build 116** and **Mac build 99** run CARE Planaria restoration and OrganoidTracker nuclear position detection locally after setup. Import lineage graphs separately. Mesmer and N2V2 still require external results. See the [Model Zoo guide](MODEL_LIBRARY.md) for platform support and optional runtimes.

**F1** opens the user manual inside Loci. The [CLI guide](CLI.md) covers terminal workflows. Linux, Windows ARM and Intel Mac installers are unavailable. [Release status](RELEASE_STATUS.md)
