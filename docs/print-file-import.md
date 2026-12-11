# Print file import

Open **Cost Calculator → Print Files → Add Print File** to select or drop several sliced files. The same picker supports adding files later and replacing a file. A replacement takes effect after parsing succeeds. Select **Import into single-file calculator** for the existing form, previews, and 3MF paint-area workflow.

Set the number of **Commercial sets**. Each file supplies one component per set. **Parts per run** determines the number of executions, rounded up. **Print runs** can be overridden to produce extras. For example, a plate with two base pieces needs five executions for ten sets. Enter the time and material for the whole plate, including any slicer-reported purge and supports. Assembly and order consumables are entered per set. Overhead, margin or markup, minimum charge, discount and shipping apply to the order. The app reports combined printer-hours separately from a delivery date.

Confirmed quotes store file parameters and priced batch lines, including names, material assignments and run quantities. **Edit Print Files** in history reopens the same quote. The editor recalculates with current shop rates. Backups and text/PDF exports use the existing quote record. When a file uses more than one filament line, stock usage needs manual recording because production tracks one spool per job.

## Import limits

The picker accepts files up to 100 MiB. The worker reads plain G-code header and footer slices, and limits expanded G-code inside an archive to 100 MiB. It limits individual extracted metadata entries to 4 MiB. For a 3MF with multiple identified sliced plates, export one file per plate. A geometry-only 3MF can be added as a draft for manual entry. The batch flow skips previews and geometry. The single-file calculator keeps the legacy preview and paint-area extraction path, which still does bounded work on the main thread.

## Diagnose the chooser on Ubuntu

1. Run `npm run dev` in the desktop session that reproduces the issue. In Chromium DevTools, enable **Verbose** console messages and filter by `[Print file import]`. Click **Add Print File** once.
2. If the chooser hangs before confirmation, note whether `picker opened` appears and whether `picker confirmed` or `picker cancelled` appears. With an open chooser and either event still absent, app parsing and quote persistence have yet to start.
3. Reproduce with the same directory in a second Chromium profile, then in a different directory on the local disk. From the same graphical session, run `systemctl --user status xdg-desktop-portal.service xdg-desktop-portal-gnome.service` and `journalctl --user -u xdg-desktop-portal.service -u xdg-desktop-portal-gnome.service --since "10 minutes ago"`. Look for messages at the time of the attempt. The portal backend services vary by desktop.
4. Drop the same file on the calculator. If it stalls after confirmation or during a drop, record the queue phase and the timing entries. The Performance panel shows long tasks on the main thread. The diagnostic logs distinguish selection, local read/archive indexing, extraction, parsing, consolidation and persistence. Avoid sharing logs containing confidential file names.

A headless Chromium test exercised mixed formats, replacement, cancellation and persistence. On Ubuntu 24.04, a second run with a real chooser under an isolated X11 and D-Bus session opened, cancelled, reopened and confirmed a local file. It did not reproduce the intermittent freeze. The regular desktop journal showed a portal backend disconnect followed by a GNOME portal restart at 12:57 on 2026-12-11. There is no matching upload trace for that entry, so it cannot establish the cause.

## Local performance check

Chromium parsed synthetic files with known time and weight in the header/footer. The timings below exclude fixture generation and include worker startup for the new path. The earlier plain G-code reader already sliced both ends.

| Fixture | Previous pipeline | Current worker | Previous main-thread tasks ≥ 50 ms | Current |
| --- | ---: | ---: | ---: | ---: |
| 1 MiB G-code | 4 ms | 37 ms | 0 | 0 |
| 10 MiB G-code | 21 ms | 48 ms | 0 | 0 |
| 50 MiB G-code | 11 ms | 43 ms | 0 | 0 |
| 100 MiB G-code | 23 ms | 49 ms | 0 | 0 |
| Sequential 50 + 100 + 100 MiB G-code | 44 ms | 109 ms | 0 | 0 |
| 3MF with 50 MiB expanded G-code and geometry | 730 ms | 109 ms | 5, longest 175 ms | 0 |

These are local smoke measurements. Archive structure, device speed and browser caching affect timings.
