const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const {
    decodeWav,
    decodeWavAsync,
    detectBeats,
    detectBeatsAsync
} = require("../src/beatDetect");

function createBeatSampleWav(sampleRate, durationSeconds, bpm) {
    const sampleCount = Math.floor(sampleRate * durationSeconds);
    const dataSize = sampleCount * 2;
    const wav = Buffer.alloc(44 + dataSize);

    wav.write("RIFF", 0);
    wav.writeUInt32LE(36 + dataSize, 4);
    wav.write("WAVE", 8);
    wav.write("fmt ", 12);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(sampleRate, 24);
    wav.writeUInt32LE(sampleRate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write("data", 36);
    wav.writeUInt32LE(dataSize, 40);

    const beatInterval = 60 / bpm;
    const firstBeat = 0.25;
    const clickDuration = 0.035;

    for (let i = 0; i < sampleCount; i += 1) {
        const time = i / sampleRate;
        const beatNumber = Math.round((time - firstBeat) / beatInterval);
        const beatTime = firstBeat + beatNumber * beatInterval;
        const elapsed = time - beatTime;
        let value = 0;

        if (beatNumber >= 0 && elapsed >= 0 && elapsed < clickDuration) {
            const decay = Math.exp(-elapsed * 90);
            value = 0.8 * decay * (
                Math.sin(2 * Math.PI * 1100 * elapsed)
                + 0.35 * Math.sin(2 * Math.PI * 2310 * elapsed)
            );
        }

        const pcm = Math.max(-1, Math.min(1, value));
        wav.writeInt16LE(Math.round(pcm * 32767), 44 + i * 2);
    }

    return wav;
}

async function run() {
    const samplePath = path.join(os.tmpdir(), `beat-marker-sample-${process.pid}.wav`);
    const sampleRate = 16000;

    try {
        fs.writeFileSync(samplePath, createBeatSampleWav(sampleRate, 10, 120));
        const decoded = decodeWav(fs.readFileSync(samplePath));
        assert.strictEqual(decoded.sampleRate, sampleRate);
        assert.strictEqual(decoded.channels, 1);
        assert.strictEqual(decoded.samples.length, sampleRate * 10);
        assert(decoded.samples.some((sample) => Math.abs(sample) > 0.5));

        const result = detectBeats(decoded.samples, decoded.sampleRate);
        assert(Math.abs(result.bpm - 120) <= 3, `Expected about 120 BPM, got ${result.bpm}`);
        assert(result.beatTimes.length >= 17, `Expected at least 17 beats, got ${result.beatTimes.length}`);
        assert(Math.abs(result.beatTimes[0] - 0.25) < 0.1);

        const intervals = [];
        for (let i = 1; i < result.beatTimes.length; i += 1) {
            intervals.push(result.beatTimes[i] - result.beatTimes[i - 1]);
        }
        const averageInterval = intervals.reduce((sum, value) => sum + value, 0) / intervals.length;
        assert(Math.abs(averageInterval - 0.5) <= 0.04);

        let lastProgress = 0;
        const asyncDecoded = await decodeWavAsync(fs.readFileSync(samplePath), (ratio) => {
            assert(ratio >= lastProgress);
            lastProgress = ratio;
        });
        const asyncResult = await detectBeatsAsync(
            asyncDecoded.samples,
            asyncDecoded.sampleRate,
            { sensitivity: 50 },
            (ratio) => {
                assert(ratio >= 0 && ratio <= 1);
            }
        );
        assert(Math.abs(asyncResult.bpm - result.bpm) < 0.01);
        assert.strictEqual(asyncResult.beatTimes.length, result.beatTimes.length);

        const invalidHeader = Buffer.alloc(12);
        invalidHeader.write("NOPE", 0);
        invalidHeader.write("WAVE", 8);
        assert.throws(
            () => decodeWav(invalidHeader),
            /not a little-endian RIFF\/WAVE/
        );
        assert.throws(
            () => detectBeats(new Float32Array(0), sampleRate),
            /no samples/
        );

        console.log(
            `Beat detection sample passed: ${result.bpm.toFixed(1)} BPM, `
            + `${result.beatTimes.length} beats.`
        );
    } finally {
        if (fs.existsSync(samplePath)) fs.unlinkSync(samplePath);
    }
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
