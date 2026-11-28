const { decodeWavAsync } = require("./beatDetect");

function createClipError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
}

async function getSelectedAudioSourceClip(premiere) {
    const project = await premiere.Project.getActiveProject();
    if (!project) {
        throw createClipError("NO_SEQUENCE", "No sequence is open. Open a sequence and try again.");
    }

    const sequence = await project.getActiveSequence();
    if (!sequence) {
        throw createClipError("NO_SEQUENCE", "No sequence is open. Open a sequence and try again.");
    }

    const selection = await sequence.getSelection();
    const selectedItems = await selection.getTrackItems();
    if (!selectedItems.length) {
        throw createClipError(
            "NO_CLIP_SELECTED",
            "No timeline clip is selected. Select an audio clip or a video clip with audio and try again."
        );
    }

    const selectedAudioClips = [];
    const trackCount = await sequence.getAudioTrackCount();
    for (let trackIndex = 0; trackIndex < trackCount; trackIndex += 1) {
        const track = await sequence.getAudioTrack(trackIndex);
        const clips = track.getTrackItems(premiere.Constants.TrackItemType.CLIP, false);

        for (let clipIndex = 0; clipIndex < clips.length; clipIndex += 1) {
            if (await clips[clipIndex].getIsSelected()) {
                selectedAudioClips.push(clips[clipIndex]);
            }
        }
    }

    if (selectedAudioClips.length > 1) {
        throw createClipError("MULTIPLE_AUDIO_CLIPS", "Select one audio clip at a time.");
    }

    let clip = selectedAudioClips[0];
    if (!clip) {
        const videoTrackCount = await sequence.getVideoTrackCount();
        const selectedVideoClips = [];
        for (let trackIndex = 0; trackIndex < videoTrackCount; trackIndex += 1) {
            const track = await sequence.getVideoTrack(trackIndex);
            const clips = track.getTrackItems(premiere.Constants.TrackItemType.CLIP, false);

            for (let clipIndex = 0; clipIndex < clips.length; clipIndex += 1) {
                if (await clips[clipIndex].getIsSelected()) {
                    selectedVideoClips.push(clips[clipIndex]);
                }
            }
        }

        if (selectedVideoClips.length > 1) {
            throw createClipError("MULTIPLE_AUDIO_CLIPS", "Select one clip at a time.");
        }
        clip = selectedVideoClips[0];
    }

    if (!clip) {
        throw createClipError("NO_AUDIO", "The selected clip has no audio. Select an audio clip or a video clip with audio.");
    }

    const projectItem = await clip.getProjectItem();
    const clipProjectItem = premiere.ClipProjectItem.cast(projectItem);
    const mediaPath = await clipProjectItem.getMediaFilePath();
    console.log("[Beat Marker] Premiere media path:", mediaPath);
    if (!mediaPath) {
        throw createClipError("SOURCE_PATH_UNAVAILABLE", "Could not find the selected clip's source media file.");
    }

    const [name, startTime, inPoint, outPoint, speed, reversed] = await Promise.all([
        clip.getName(),
        clip.getStartTime(),
        clip.getInPoint(),
        clip.getOutPoint(),
        clip.getSpeed(),
        clip.isSpeedReversed()
    ]);

    return {
        project,
        sequence,
        clip,
        name,
        mediaPath,
        startSeconds: startTime.seconds,
        inPointSeconds: inPoint.seconds,
        outPointSeconds: outPoint.seconds,
        speed,
        reversed
    };
}

function toFileUrl(filePath) {
    console.log("[Beat Marker] toFileUrl input:", filePath);
    let url;
    if (/^file:\/\//i.test(filePath)) {
        url = filePath;
    } else {
        const normalizedPath = filePath.replace(/\\/g, "/");
        url = normalizedPath.indexOf("//") === 0
            ? `file:${normalizedPath}`
            : `file:///${normalizedPath.replace(/^\/+/, "")}`;
    }
    console.log("[Beat Marker] toFileUrl output:", url);
    return url;
}

function toArrayBuffer(input) {
    if (input instanceof ArrayBuffer) return input;
    if (ArrayBuffer.isView(input)) {
        return input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength);
    }
    throw new Error("Source media data is not an ArrayBuffer.");
}

function toUint8Array(input) {
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
        return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new Error("Source media data is not an ArrayBuffer or typed array.");
}

function getAudioContextConstructor() {
    if (typeof AudioContext !== "undefined") return AudioContext;
    return null;
}

async function decodeWithWebAudio(data, AudioContextConstructor, onProgress) {
    const context = new AudioContextConstructor();
    try {
        const audioBuffer = await context.decodeAudioData(toArrayBuffer(data));
        if (!audioBuffer.numberOfChannels || !audioBuffer.length || !audioBuffer.sampleRate) {
            throw new Error("The media contains no decodable audio samples.");
        }

        const channels = [];
        for (let channel = 0; channel < audioBuffer.numberOfChannels; channel += 1) {
            channels.push(audioBuffer.getChannelData(channel));
        }

        const samples = new Float32Array(audioBuffer.length);
        const chunkSize = 32768;
        for (let start = 0; start < samples.length; start += chunkSize) {
            const end = Math.min(samples.length, start + chunkSize);
            for (let frame = start; frame < end; frame += 1) {
                let monoSample = 0;
                for (let channel = 0; channel < channels.length; channel += 1) {
                    monoSample += channels[channel][frame];
                }
                samples[frame] = monoSample / channels.length;
            }
            if (onProgress) onProgress(end / samples.length);
            if (end < samples.length) {
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        }

        return {
            samples,
            sampleRate: audioBuffer.sampleRate,
            channels: audioBuffer.numberOfChannels
        };
    } finally {
        if (typeof context.close === "function") await context.close();
    }
}

async function decodeMp3Async(data, onProgress, Mp3Module) {
    const bytes = toUint8Array(data);
    if (!bytes.length) throw new Error("The MP3 file is empty.");
    if (onProgress) onProgress(0.01, "Initializing the MP3 decoder...");
    console.log("[Beat Marker] MP3 source bytes:", bytes.byteLength);

    await new Promise((resolve) => setTimeout(resolve, 0));
    const mp3 = Mp3Module || require("js-mp3");
    const decoder = mp3.newDecoder(toArrayBuffer(data));
    if (!decoder) {
        throw new Error("The MP3 decoder could not initialize this file.");
    }

    const frameCount = decoder.frameStarts && decoder.frameStarts.length;
    const sourceSampleRate = decoder.sampleRate;
    if (!frameCount || !sourceSampleRate || !decoder.buf) {
        throw new Error("The MP3 file contains no decodable audio frames.");
    }

    console.log("[Beat Marker] Pure-JS MP3 decoder initialized; frames:", frameCount);
    if (onProgress) onProgress(0.01, "Decoding MP3 audio...");
    await new Promise((resolve) => setTimeout(resolve, 0));

    const downsampleStep = Math.max(1, Math.round(sourceSampleRate / 11025));
    let samples = new Float32Array(4096);
    let totalSamples = 0;
    let sampleSum = 0;
    let samplesInWindow = 0;
    let channelCount = 0;
    let frameBuffer = decoder.buf;
    const progressInterval = 128;
    // Avoid js-mp3's whole-file PCM concatenation; process and release one frame at a time.
    decoder.buf = null;

    for (let frameIndex = 0; frameIndex < frameCount; frameIndex += 1) {
        if (frameIndex > 0) {
            const result = decoder.readFrame();
            if (result.err) {
                throw new Error(`Could not decode MP3 frame ${frameIndex + 1}: ${result.err}`);
            }
            frameBuffer = decoder.buf;
            decoder.buf = null;
        }

        const channels = decoder.frame.header.numberOfChannels();
        if (channelCount && channels !== channelCount) {
            throw new Error("The MP3 decoder reported a changing channel count.");
        }
        channelCount = channels;

        const bytesPerSampleFrame = channels * 2;
        if (!frameBuffer || frameBuffer.byteLength % bytesPerSampleFrame !== 0) {
            throw new Error(`The MP3 decoder returned invalid PCM for frame ${frameIndex + 1}.`);
        }
        const pcm = new DataView(frameBuffer);
        const pcmFrameCount = frameBuffer.byteLength / bytesPerSampleFrame;

        for (let frame = 0; frame < pcmFrameCount; frame += 1) {
            let monoSample = 0;
            for (let channel = 0; channel < channels; channel += 1) {
                const offset = (frame * channels + channel) * 2;
                monoSample += pcm.getInt16(offset, true) / 32768;
            }
            sampleSum += monoSample / channels;
            samplesInWindow += 1;

            if (samplesInWindow >= downsampleStep) {
                if (totalSamples === samples.length) {
                    const expandedSamples = new Float32Array(samples.length * 2);
                    expandedSamples.set(samples);
                    samples = expandedSamples;
                }
                samples[totalSamples] = sampleSum / samplesInWindow;
                totalSamples += 1;
                sampleSum = 0;
                samplesInWindow = 0;
            }
        }

        if ((frameIndex + 1) % progressInterval === 0 || frameIndex + 1 === frameCount) {
            if (onProgress) {
                onProgress((frameIndex + 1) / frameCount, "Decoding MP3 audio...");
            }
            if ((frameIndex + 1) % 1024 === 0 || frameIndex + 1 === frameCount) {
                console.log(`[Beat Marker] Decoded MP3 frames ${frameIndex + 1}/${frameCount}.`);
            }
            if (frameIndex + 1 < frameCount) {
                await new Promise((resolve) => setTimeout(resolve, 0));
            }
        }
    }

    if (samplesInWindow) {
        if (totalSamples === samples.length) {
            const expandedSamples = new Float32Array(samples.length * 2);
            expandedSamples.set(samples);
            samples = expandedSamples;
        }
        samples[totalSamples] = sampleSum / samplesInWindow;
        totalSamples += 1;
    }

    if (!totalSamples) throw new Error("The MP3 file contains no decodable audio samples.");

    return {
        samples: samples.subarray(0, totalSamples),
        sampleRate: sourceSampleRate / downsampleStep,
        channels: channelCount
    };
}

async function decodeSourceAudio(
    mediaPath,
    data,
    onProgress,
    AudioContextConstructor,
    Mp3Module
) {
    if (/\.wav$/i.test(mediaPath)) {
        try {
            return await decodeWavAsync(data, onProgress);
        } catch (wavError) {
            if (!AudioContextConstructor) {
                throw createClipError("AUDIO_DECODE_FAILED", `Could not decode audio: ${wavError.message}`);
            }
        }
    }

    if (/\.mp3$/i.test(mediaPath)) {
        try {
            return await decodeMp3Async(data, onProgress, Mp3Module);
        } catch (error) {
            throw createClipError("AUDIO_DECODE_FAILED", `Could not decode MP3 audio: ${error.message}`);
        }
    }

    if (!AudioContextConstructor) {
        throw createClipError(
            "AUDIO_DECODE_UNAVAILABLE",
            "Could not decode audio: this UXP host does not expose Web Audio decoding. Compressed-media support requires a local decoder."
        );
    }

    try {
        return await decodeWithWebAudio(data, AudioContextConstructor, onProgress);
    } catch (error) {
        throw createClipError(
            "AUDIO_DECODE_FAILED",
            `Could not decode audio: the UXP audio decoder could not read this source. It may have no audio stream or use an unsupported codec/container. ${error.message}`
        );
    }
}

async function readSelectedAudio(
    premiere,
    uxp,
    onProgress,
    AudioContextConstructor,
    Mp3Module
) {
    const selected = await getSelectedAudioSourceClip(premiere);

    const storage = uxp.storage;
    const fileSystem = storage && storage.localFileSystem;
    const binaryFormat = storage && storage.formats && storage.formats.binary;
    if (!fileSystem || !binaryFormat || typeof fileSystem.getEntryWithUrl !== "function") {
        throw createClipError("FILE_ACCESS_UNAVAILABLE", "Local source-file access is unavailable in this UXP host.");
    }

    let entry;
    try {
        const fileUrl = toFileUrl(selected.mediaPath);
        console.log("[Beat Marker] getEntryWithUrl argument:", fileUrl);
        entry = await fileSystem.getEntryWithUrl(fileUrl);
        console.log("[Beat Marker] getEntryWithUrl succeeded:", fileUrl);
    } catch (error) {
        throw createClipError(
            "SOURCE_FILE_UNAVAILABLE",
            `Could not access the source media file. Check that it is online and the plugin has local-file access. ${error.message}`
        );
    }

    let data;
    try {
        data = await entry.read({ format: binaryFormat });
    } catch (error) {
        throw createClipError(
            "SOURCE_FILE_UNREADABLE",
            `Could not read the source media file. ${error.message}`
        );
    }

    const decoded = await decodeSourceAudio(
        selected.mediaPath,
        data,
        onProgress,
        AudioContextConstructor || getAudioContextConstructor(),
        Mp3Module
    );

    return {
        ...selected,
        samples: decoded.samples,
        sampleRate: decoded.sampleRate,
        channels: decoded.channels
    };
}

exports.getSelectedAudioSourceClip = getSelectedAudioSourceClip;
exports.readSelectedAudio = readSelectedAudio;
