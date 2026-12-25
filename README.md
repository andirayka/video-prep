# video-prep

Status: built, unit tested, and checked on an Android 16 emulator. Nothing has run on a phone yet.

A phone video is often too large to send, and shrinking one fails in ways that depend on the
file, the phone and what Android does to the app meanwhile. This is a small React Native
(Android) app around one native module that trims a video, gets it under a size you choose, and
gives every failure a defined end.

| Cut and choose a size | The result | A damaged original |
| --- | --- | --- |
| ![A strip of pictures with two handles, a target of 25 MB, and the plan: about 7.2 MB in full quality](docs/screenshots/2-trim.png) | ![The new file with 7.3 MB next to the original with 12.4 MB](docs/screenshots/3-result.png) | ![This video is damaged. It cannot be read to the end](docs/screenshots/5-damaged.png) |

The videos are generated test patterns.

## How it works

```
 React Native                                    Kotlin (modules/video-prep)
 ┌──────────────────────────────┐               ┌───────────────────────────────────────────┐
 │ EditScreen: trim, target MB  │   inspect     │ VideoReader   facts, key frames, pictures │
 │   │                          │ ◀───────────▶ │                                           │
 │   ▼                          │               │                                           │
 │ planExport()   pure code     │  startExport  │ Exports       one job, journal, file names│
 │   unchanged │ copy │ encode  │ ────────────▶ │   │                                       │
 │   │ refused                  │               │   ▼                                       │
 │   ▼                          │   onState     │ ExportService foreground service          │
 │ one screen per ExportState   │ ◀──────────── │   Media3 Transformer ─▶ name.mp4.part     │
 └──────────────────────────────┘               │   read the file, check size and length    │
                                                │   rename ─▶ name.mp4                      │
                                                └───────────────────────────────────────────┘
```

TypeScript decides **what** to make, in [`src/plan.ts`](src/plan.ts). Kotlin makes it, checks it
and cleans up. The contract between them is one file:
[`types.ts`](modules/video-prep/src/types.ts).

### What the planner decides

| Case | Plan |
| --- | --- |
| Not trimmed, already under the target | `unchanged`: nothing to do |
| Starts on a key frame and the cut part fits | `copy`: same compressed frames, no quality loss |
| Anything else that can be watchable | `encode`: the source size first, then 1080, 720, 540, 480 or 360 on the short side |
| Not watchable even at the smallest size | `refused`, with the smallest size and the longest clip that do work |

It never asks for more bits than the source has, or for a larger picture than the source shows,
apart from rounding odd sides to even ones. "Watchable" means at least 0.04 bits per pixel per
frame, and it aims for 0.08. A source that has fewer bits than that only needs as many as it has.
Those two numbers are rules of thumb, not measurements.

A video whose pixels are not square is always converted, because Media3 does not copy those.

### Why the start of the cut matters

```
 key     changes only              key
 [I] p p p p p p p p p p p p p p p [I] p p p p p p
  ▲            ▲
  │            └ a copy from here has nothing to apply its changes to
  └ a copy may start here
```

A key frame is a whole picture. The frames after it store only what changed. A copied clip must
therefore start on a key frame. Anywhere else, the frames have to be decoded and encoded again.
The app then offers to move the start back to the key frame, if that makes a copy possible. The
end of a cut has no such problem in a video without B-frames: later frames are simply left out.

### How each failure ends

| What happens | Code | What is left |
| --- | --- | --- |
| Original deleted or access lost | `source_missing` | no file |
| Damaged, or shorter than it claims | `source_unreadable` | no file |
| Codec missing on this phone | `unsupported_codec` | no file |
| HDR that this phone cannot convert | `hdr_unsupported` | no file |
| Disk full, before or during the export | `no_space` | no file |
| Still over the limit after one corrected encode | `over_target` | no file |
| Android's time limit for the service | `time_limit` | no file |
| User cancels | state `cancelled` | no file |
| Process killed | state `interrupted` at the next start | partial file until then |

HDR input is converted to standard colour when it has to be encoded. A copy keeps it as it is.

One case is not a failure: a file deleted during the export can stay readable for a process that
already has it open. The export then finishes normally.

### Android's rules for the background

From the [Android documentation](https://developer.android.com/develop/background-work/services/fgs/service-types),
read in December 2026:

- Android 15 and later have a `mediaProcessing` service type. All services of that type share
  6 hours in every 24. Then `onTimeout` is called and the service has a few seconds to stop.
  Bringing the app to the foreground resets that time.
- Android 14 needs a declared type too, but does not have that one. Local file processing falls
  under `dataSync`, so this app uses `dataSync` before Android 15.
- An app that targets Android 14 or later must also declare its service types in the Play Console.

## Run it

Needs Node 24 or newer, the Android SDK and JDK 17. Android 10 (API 29) or later.

```sh
npm install
npm run check        # types and unit tests
npm run build:apk    # android/app/build/outputs/apk/release/app-release.apk
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

## Verify it

```sh
npm run verify:emulator    # DEVICE=emulator-5556 to choose one
```

The last run passed every step ([output](docs/evidence/verify-emulator.log)). It needs a booted emulator, the release APK, and `ffmpeg` and `ffprobe`
on the computer with `libx264` and `libx265` (`brew install ffmpeg`). It generates its videos,
drives the app through the real file picker, pulls the results and judges them with ffprobe:

- a cut at a key frame has the same compressed frames as the original, by hash;
- a cut between key frames starts with the picture the original has at that moment;
- length within one frame at each end of the cut (2/30 s), and size at or under the target;
- a rotated portrait video is still upright, by the colour at its top and bottom;
- a silent video stays silent, and damaged files are refused;
- cancel while the file is being written leaves no file; a kill leaves a partial file, and the next
  start removes it;
- an export finishes in the background, with the right service type and moving progress;
- a deleted original and an HDR video have a defined end. This emulator cannot convert HDR, so what
  passed is the clear refusal, not the conversion.

Running it for the first time found bugs that the unit tests could not see. A second try with
only a lower bitrate gave the same file size, so it now also makes the picture smaller. A file whose
data stops half way ended as "The export failed" and not as damaged. The notification showed the name
of the unfinished file.

It uninstalls the app and deletes its test videos at the end.

The unit tests cover the planner, the trim rules and the texts. In
[`break-check.txt`](docs/evidence/break-check.txt) four rules were broken on purpose and the tests
noticed each one.

### Still to check on a real phone

Emulators encode in software and have no real camera files. On a phone:

1. Record in portrait, in HDR, and in 4K at 60 frames per second. Export each to 10 MB and play
   the result in the app you would send it with.
2. Start a long export, lock the screen, and wait for the "Your video is ready" notification.
3. Turn on TalkBack, focus a trim handle, and move it with the volume keys and with the actions menu.
4. Drag both handles with a thumb. With gesture navigation, check that the back gesture stays away.
5. Fill the storage almost completely, then export. Expect "Not enough free space".
6. On Android 15 or later, make the time limit short, start a long export and go to the home screen.
   Expect "Android stopped the export":

```sh
adb shell device_config put activity_manager media_processing_fgs_timeout_duration 60000
adb shell device_config delete activity_manager media_processing_fgs_timeout_duration   # afterwards
```

## Known limits

- The Kotlin code has no unit tests. The emulator check is what covers it, and it leaves out:
  - the full disk, the time limit, unsupported codecs, and the `busy` and `not_allowed` answers;
  - `over_target`, and an encode after a copy that came out too large;
  - a cancel in the short moment when Media3 closes the file, which a script cannot hit reliably,
    and a cancel from the notification;
  - notifications that are not allowed, and a reload of the JavaScript during an export;
  - a finished file that is found again after the process died;
  - videos whose pixels are not square.
- A copied clip can end a few frames early if the source has B-frames, because copying stops at the
  first frame, in stored order, that lies past the end.
- The size of a copy is estimated from the average bitrate. If it comes out over the limit, the app
  encodes instead.
- A video whose data stops half way is recognised only after about 25 seconds, when Media3 gives up
  waiting for more.
- Converted videos are H.264. A copy keeps its codec, so an HEVC video stays HEVC. The file index is
  at the end, which suits sending a file, not streaming it.
- On a long video one step of a finger is more than 0.1 s. The accessibility actions move exactly
  0.1 s or 1 s. There is no zoom on the timeline and no video preview.
- Finished files stay in the app's folder until the app is uninstalled.
- There is no picture of what the result will look like before exporting.

Built with Expo SDK 58, React Native 0.88.2 and Media3 1.11.2. MIT license.
