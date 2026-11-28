const assert = require("assert");

const { getSelectedAudioSourceClip, readSelectedAudio } = require("../src/premiereClip");

function createPcmFrame(frameSamples) {
    const pcm = Buffer.alloc(frameSamples.length * 4);
    frameSamples.forEach((channels, index) => {
        pcm.writeInt16LE(Math.round(channels[0] * 32768), index * 4);
        pcm.writeInt16LE(Math.round(channels[1] * 32768), index * 4 + 2);
    });
    return pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength);
}

function createMockMp3Module(frames, sampleRate) {
    const module = { instances: [] };
    module.newDecoder = (input) => {
        assert(input instanceof ArrayBuffer);
        const decoder = {
            inputLength: input.byteLength,
            sampleRate: sampleRate || 44100,
            frameStarts: frames.map((frame, index) => index),
            frameIndex: 0,
            buf: createPcmFrame(frames[0]),
            frame: { header: { numberOfChannels: () => 2 } },
            readFrame() {
                assert.strictEqual(this.buf, null);
                this.frameIndex += 1;
                if (this.frameIndex >= frames.length) {
                    return { err: "UnexpectedEOF" };
                }
                this.buf = createPcmFrame(frames[this.frameIndex]);
                return {};
            }
        };
        module.instances.push(decoder);
        return decoder;
    }
    return module;
}

function createWavSample() {
    const dataSize = 8;
    const wav = Buffer.alloc(44 + dataSize);

    wav.write("RIFF", 0);
    wav.writeUInt32LE(36 + dataSize, 4);
    wav.write("WAVE", 8);
    wav.write("fmt ", 12);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16000, 24);
    wav.writeUInt32LE(32000, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(dataSize, 40);
    wav.writeInt16LE(0, 44);
    wav.writeInt16LE(12000, 46);
    wav.writeInt16LE(-12000, 48);
    wav.writeInt16LE(0, 50);

    return wav;
}

function createPremiereApi(options) {
    const settings = options || {};
    const clip = settings.clip || {
        getIsSelected: async () => true,
        getProjectItem: async () => ({
            getMediaFilePath: async () => settings.mediaPath || "C:\\Media\\Track Audio.wav"
        }),
        getName: async () => "Track Audio",
        getStartTime: async () => ({ seconds: 5 }),
        getInPoint: async () => ({ seconds: 1 }),
        getOutPoint: async () => ({ seconds: 8 }),
        getSpeed: async () => 1,
        isSpeedReversed: async () => false
    };
    const sequence = settings.sequence || {
        getSelection: async () => ({
            getTrackItems: async () => settings.selectedItems || [clip]
        }),
        getAudioTrackCount: async () => 1,
        getAudioTrack: async () => ({
            getTrackItems: () => settings.audioClips || [clip]
        }),
        getVideoTrackCount: async () => settings.videoClips ? 1 : 0,
        getVideoTrack: async () => ({
            getTrackItems: () => settings.videoClips || []
        })
    };

    return {
        Project: {
            getActiveProject: async () => settings.project === null
                ? null
                : { getActiveSequence: async () => sequence }
        },
        ClipProjectItem: {
            cast: (projectItem) => projectItem
        },
        Constants: { TrackItemType: { CLIP: 1 } }
    };
}

async function run() {
    const premiere = createPremiereApi();
    const selected = await getSelectedAudioSourceClip(premiere);
    assert.strictEqual(selected.name, "Track Audio");
    assert.strictEqual(selected.startSeconds, 5);
    assert.strictEqual(selected.inPointSeconds, 1);
    assert.strictEqual(selected.speed, 1);
    assert.strictEqual(selected.mediaPath, "C:\\Media\\Track Audio.wav");

    const sample = createWavSample();
    let requestedUrl = "";
    let requestedFormat = null;
    const uxp = {
        storage: {
            formats: { binary: "binary" },
            localFileSystem: {
                getEntryWithUrl: async (url) => {
                    requestedUrl = url;
                    return {
                        read: async (options) => {
                            requestedFormat = options.format;
                            return sample;
                        }
                    };
                }
            }
        }
    };
    const source = await readSelectedAudio(premiere, uxp);
    assert.strictEqual(requestedUrl, "file:///C:/Media/Track Audio.wav");
    assert.strictEqual(requestedFormat, "binary");
    assert.strictEqual(source.sampleRate, 16000);
    assert.strictEqual(source.channels, 1);
    assert.strictEqual(source.samples.length, 4);

    const pathCases = [
        {
            path: "C:\\Users\\Administrator\\Music\\Untitled\\Toxic Lyrikali - Hate (Official Video).mp3",
            url: "file:///C:/Users/Administrator/Music/Untitled/Toxic Lyrikali - Hate (Official Video).mp3"
        },
        {
            path: "C:\\Media\\Toxic%20Lyrikali.mp3",
            url: "file:///C:/Media/Toxic%20Lyrikali.mp3"
        },
        {
            path: "C:\\Media\\Toxic%2520Lyrikali.mp3",
            url: "file:///C:/Media/Toxic%2520Lyrikali.mp3"
        }
    ];
    for (let pathIndex = 0; pathIndex < pathCases.length; pathIndex += 1) {
        let openedUrl = "";
        const mp3Module = createMockMp3Module([
            [[0.2, 0.1], [0.4, 0.2]],
            [[0.6, 0.3], [0.8, 0.4]]
        ]);
        const pathUxp = {
            storage: {
                formats: { binary: "binary" },
                localFileSystem: {
                    getEntryWithUrl: async (url) => {
                        openedUrl = url;
                        return { read: async () => Buffer.from("audio data") };
                    }
                }
            }
        };
        const mp3Source = await readSelectedAudio(
            createPremiereApi({ mediaPath: pathCases[pathIndex].path }),
            pathUxp,
            undefined,
            undefined,
            mp3Module
        );
        assert.strictEqual(mp3Source.sampleRate, 11025);
        assert.strictEqual(openedUrl, pathCases[pathIndex].url);
    }

    await assert.rejects(
        () => getSelectedAudioSourceClip(createPremiereApi({ selectedItems: [] })),
        (error) => error.code === "NO_CLIP_SELECTED"
    );
    await assert.rejects(
        () => getSelectedAudioSourceClip(createPremiereApi({
            selectedItems: [{}],
            audioClips: []
        })),
        (error) => error.code === "NO_AUDIO"
    );
    await assert.rejects(
        () => getSelectedAudioSourceClip(createPremiereApi({ project: null })),
        (error) => error.code === "NO_SEQUENCE"
    );
    const mp3Progress = [];
    const mp3Stages = [];
    const mp3Frames = Array.from({ length: 9 }, (value, index) => [
        [index * 0.08, 0],
        [index * 0.08 + 0.02, 0]
    ]);
    const mp3Module = createMockMp3Module(mp3Frames);
    const mp3Source = await readSelectedAudio(
        createPremiereApi({ mediaPath: "C:\\Media\\Track Audio.mp3" }),
        {
            storage: {
                formats: { binary: "binary" },
                localFileSystem: {
                    getEntryWithUrl: async () => ({
                        read: async () => new Uint8Array(32769)
                    })
                }
            }
        },
        (ratio, stage) => {
            mp3Progress.push(ratio);
            mp3Stages.push(stage);
        },
        undefined,
        mp3Module
    );
    assert.strictEqual(mp3Source.sampleRate, 11025);
    assert.strictEqual(mp3Source.channels, 2);
    [0.025, 0.105, 0.185, 0.265, 0.325].forEach((expected, index) => {
        assert(Math.abs(mp3Source.samples[index] - expected) < 0.001);
    });
    assert.deepStrictEqual(mp3Progress, [0.01, 0.01, 1]);
    assert.deepStrictEqual(mp3Stages, [
        "Initializing the MP3 decoder...",
        "Decoding MP3 audio...",
        "Decoding MP3 audio..."
    ]);
    const mp3Decoder = mp3Module.instances[0];
    assert.strictEqual(mp3Decoder.inputLength, 32769);
    assert.strictEqual(mp3Decoder.frameIndex, 8);
    assert.strictEqual(mp3Decoder.buf, null);
    await assert.rejects(
        () => readSelectedAudio(
            createPremiereApi({ mediaPath: "C:\\Media\\Video.mp4" }),
            uxp
        ),
        (error) => error.code === "AUDIO_DECODE_UNAVAILABLE"
    );
    await assert.rejects(
        () => readSelectedAudio(createPremiereApi(), {
            storage: {
                formats: { binary: "binary" },
                localFileSystem: {
                    getEntryWithUrl: async () => ({
                        read: async () => Buffer.from("invalid wav data")
                    })
                }
            }
        }),
        (error) => error.code === "AUDIO_DECODE_FAILED"
            && error.message.indexOf("Could not decode audio:") === 0
    );

    let audioContextClosed = false;
    class MockAudioContext {
        async decodeAudioData(data) {
            assert(data instanceof ArrayBuffer);
            return {
                numberOfChannels: 2,
                length: 4,
                sampleRate: 8000,
                getChannelData: (channel) => (
                    channel === 0
                        ? new Float32Array([0.2, 0.4, 0.6, 0.8])
                        : new Float32Array([0.4, 0.2, 0.2, 0])
                )
            };
        }

        async close() {
            audioContextClosed = true;
        }
    }

    const videoClip = {
        getIsSelected: async () => true,
        getProjectItem: async () => ({
            getMediaFilePath: async () => "C:\\Media\\Music Video.mp4"
        }),
        getName: async () => "Music Video",
        getStartTime: async () => ({ seconds: 10 }),
        getInPoint: async () => ({ seconds: 2 }),
        getOutPoint: async () => ({ seconds: 8 }),
        getSpeed: async () => 1,
        isSpeedReversed: async () => false
    };
    const mp4Premiere = createPremiereApi({
        selectedItems: [videoClip],
        audioClips: [],
        videoClips: [videoClip]
    });
    const mp4Source = await readSelectedAudio(
        mp4Premiere,
        uxp,
        undefined,
        MockAudioContext
    );
    assert.strictEqual(mp4Source.name, "Music Video");
    assert.strictEqual(mp4Source.sampleRate, 8000);
    assert.strictEqual(mp4Source.channels, 2);
    [0.3, 0.3, 0.4, 0.4].forEach((expected, index) => {
        assert(Math.abs(mp4Source.samples[index] - expected) < 0.000001);
    });
    assert.strictEqual(audioContextClosed, true);

    console.log("Premiere selection and source-audio access tests passed.");
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
