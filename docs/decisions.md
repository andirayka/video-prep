# Decisions

## 1. Media3 Transformer does the media work

It decodes, scales, encodes, copies and writes the MP4 file, and it knows many device problems.
The module adds what an app still needs around it: a size target, a closed set of errors, one job
at a time, and files that are either complete or gone.

**Rejected:** a pipeline of `MediaCodec`, OpenGL and `MediaMuxer` by hand. It is a lot of code whose
bugs appear only on some phones. **Rejected:** an existing React Native compression library. They
take a quality or a bitrate, while the question here is "under 10 MB".

Also not built here: the file picker (`expo-document-picker`) and sharing (`expo-sharing`).

## 2. The plan is pure TypeScript, the result is checked in Kotlin

[`src/plan.ts`](../src/plan.ts) works out bitrate and resolution from facts about the file. It has
no native code in it, so its edge cases are ordinary unit tests, and the screen can show the
estimate while a finger is still moving.

A plan is a prediction: an encoder treats a bitrate as a goal. So Kotlin measures the finished file.
If a copy is too large, it encodes as planned. If an encode is too large, it tries once more with a
video bitrate and the number of pixels both lowered by the measured overshoot of the picture, because
sound and index do not shrink. The bitrate alone is not enough: on the emulator, a 12 s test video
at 854 × 480 came out at 2,031,082 bytes twice, with the second bitrate lower than the first. If that is still too large, the export fails. A file over the limit is never delivered.

**Rejected:** planning in Kotlin. The screen would need a native call for every step of a drag, and
the tests would need Gradle. **Rejected:** trusting the first result, or retrying until it fits.

## 3. Copy only from a key frame, and offer to move the start

Without a hint, Media3 1.11.2 encodes every trim that does not start at zero
(`clippingRequiresTranscode` in its `TransformerInternal`). The app looks up the key frame and sets
`setStartsAtKeyFrame` only when the cut is really on it. Times are passed in microseconds, because a
rounded time just before the key frame would make Media3 go back to the previous one.

**Rejected:** moving the start silently. The user chose that moment. **Rejected:** Media3's two
shortcuts, trim optimization and edit lists. Both are marked experimental in 1.11.2. With an edit
list the hidden frames stay in the file, and a player that ignores the list shows them.

## 4. One state that the screen can always read again

The export belongs to a foreground service, not to a screen. Kotlin holds one `ExportState`, sends
it on every change and answers `getState()`. A screen that starts later asks once and then listens.

**Rejected:** a promise that resolves when the export ends. It dies with the JavaScript that made it.

## 5. The file name says whether the export is complete

Media3 writes to `name.mp4.part`. After the checks the file is renamed, which is one step inside a
folder. A journal entry, saved before the first byte, names the expected file. At the next start:

| Journal | `name.mp4` | Meaning |
| --- | --- | --- |
| none | - | nothing was going on |
| yes | exists | it finished; show the result |
| yes | missing | it was interrupted; delete `*.part` and say so |

The service is not sticky. A restarted process could not continue the file, and starting over
without being asked would spend battery on something the user may no longer want.

**Rejected:** Media3's `resume()`. It works only for some inputs, and it needs the old partial file,
which is what we promise to clean up. For clips meant for sending, starting again is acceptable.
