const assert = require("assert");

const { getSelectedAudioSourceClip, readSelectedAudio } = require("../src/premiereClip");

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
    assert.strictEqual(requestedUrl, "file:///C:/Media/Track%20Audio.wav");
    assert.strictEqual(requestedFormat, "binary");
    assert.strictEqual(source.sampleRate, 16000);
    assert.strictEqual(source.channels, 1);
    assert.strictEqual(source.samples.length, 4);

    const pathCases = [
        {
            path: "C:\\Users\\Administrator\\Music\\Untitled\\Toxic Lyrikali - Hate (Official Video).mp3",
            url: "file:///C:/Users/Administrator/Music/Untitled/Toxic%20Lyrikali%20-%20Hate%20(Official%20Video).mp3"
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
        await assert.rejects(
            () => readSelectedAudio(
                createPremiereApi({ mediaPath: pathCases[pathIndex].path }),
                pathUxp
            ),
            (error) => error.code === "AUDIO_DECODE_UNAVAILABLE"
        );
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
    await assert.rejects(
        () => readSelectedAudio(
            createPremiereApi({ mediaPath: "C:\\Media\\Track Audio.mp3" }),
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
