# Interview notes

**1. How do you get a video under 10 MB?**
Divide the bits by the seconds, subtract the audio and the file index, and keep 5% back. Then take
the largest picture that this bitrate can carry (`planEncode` in [`src/plan.ts`](../src/plan.ts)).
Kotlin measures the finished file and tries once more, lower, if the encoder overshot (`check` in
[`ExportService.kt`](../modules/video-prep/android/src/main/java/com/andirayka/videoprep/module/ExportService.kt)).

**2. Why is one trim instant and another slow?**
The instant one starts on a key frame, so its compressed frames can be copied. Any other start needs
frames that are not in the clip, so everything is decoded and encoded again. See
[decision 3](decisions.md).

**3. What goes wrong with portrait videos?**
A phone usually stores a landscape picture plus "turn by 90 degrees". Planning with the stored sides
gives a squashed or sideways result. `displaySize` swaps them once, and everything after it works
with what the viewer sees. Media3 effects also see upright frames. The emulator check looks at the
colour at the top of the picture.

**4. And with a variable frame rate?**
The rate in the header can be wrong, so I count frames and divide by the length (`averageFps`). A
burst above the average can still cost more bits than planned. The second try handles that.

**5. What happens when the user leaves the app, or the process dies?**
A foreground service carries the export: `mediaProcessing` from Android 15, `dataSync` before. If the
process dies, nothing resumes. The next start deletes the partial file and says what happened
(`recover` in
[`Exports.kt`](../modules/video-prep/android/src/main/java/com/andirayka/videoprep/module/Exports.kt)).

**6. How do you turn Media3's errors into something people understand?**
[`Errors.kt`](../modules/video-prep/android/src/main/java/com/andirayka/videoprep/module/Errors.kt)
maps every exception to one of eleven codes. The most specific facts come first: a full disk shows
up as several different errors, so after a failed write the code looks at the free space. A read
error means "deleted" or "damaged" depending on whether the file still opens. A unit test checks that Kotlin, TypeScript and the texts have the same codes.

**7. Is the native code thread-safe?**
It avoids the question: all state is on the main thread, which is also where Transformer reports.
File reading runs on one worker thread, and its answer is dropped if the export has ended meanwhile
(`background` in `ExportService.kt`). A cold start after a finished export reads that file on the
main thread, which is a shortcut I would revisit.

**8. What is weakest here?**
The Kotlin code has no unit tests, the emulator check has not passed yet, and the phone checks have
not been run. The quality limits are rules of thumb. HDR, 4K and vendor encoders can only be judged on real phones.
