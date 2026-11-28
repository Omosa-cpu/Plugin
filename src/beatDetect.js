function toUint8Array(input) {
    if (input instanceof ArrayBuffer) return new Uint8Array(input);
    if (ArrayBuffer.isView(input)) {
        return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    throw new Error("WAV input must be an ArrayBuffer or typed array.");
}

function parseWav(input) {
    const bytes = toUint8Array(input);
    if (bytes.byteLength < 12) throw new Error("WAV file is too small.");

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const readFourCC = (offset) => String.fromCharCode(
        bytes[offset],
        bytes[offset + 1],
        bytes[offset + 2],
        bytes[offset + 3]
    );

    if (readFourCC(0) !== "RIFF" || readFourCC(8) !== "WAVE") {
        throw new Error("File is not a little-endian RIFF/WAVE file.");
    }

    let format = null;
    let dataOffset = -1;
    let dataSize = 0;
    let offset = 12;

    while (offset + 8 <= bytes.byteLength) {
        const chunkId = readFourCC(offset);
        const chunkSize = view.getUint32(offset + 4, true);
        const chunkStart = offset + 8;
        const chunkEnd = chunkStart + chunkSize;

        if (chunkEnd > bytes.byteLength) {
            throw new Error("WAV file contains a truncated chunk.");
        }

        if (chunkId === "fmt ") {
            if (chunkSize < 16) throw new Error("WAV format chunk is incomplete.");
            format = {
                encoding: view.getUint16(chunkStart, true),
                channels: view.getUint16(chunkStart + 2, true),
                sampleRate: view.getUint32(chunkStart + 4, true),
                blockAlign: view.getUint16(chunkStart + 12, true),
                bitsPerSample: view.getUint16(chunkStart + 14, true)
            };
        } else if (chunkId === "data") {
            dataOffset = chunkStart;
            dataSize = chunkSize;
        }

        offset = chunkEnd + (chunkSize % 2);
    }

    if (!format || dataOffset < 0) {
        throw new Error("WAV file must contain format and audio data chunks.");
    }
    if (format.encoding !== 1) {
        throw new Error("Only uncompressed integer PCM WAV audio is supported.");
    }
    if (!format.channels || !format.sampleRate) {
        throw new Error("WAV file has an invalid channel count or sample rate.");
    }
    if ([8, 16, 24, 32].indexOf(format.bitsPerSample) < 0) {
        throw new Error("WAV PCM must use 8-, 16-, 24-, or 32-bit samples.");
    }

    const bytesPerSample = format.bitsPerSample / 8;
    const minimumBlockAlign = format.channels * bytesPerSample;
    if (format.blockAlign < minimumBlockAlign || !format.blockAlign) {
        throw new Error("WAV file has an invalid block alignment.");
    }

    const frameCount = Math.floor(dataSize / format.blockAlign);
    if (!frameCount) throw new Error("WAV file contains no audio samples.");

    return {
        view,
        dataOffset,
        frameCount,
        bytesPerSample,
        format
    };
}

function decodeFrame(view, frameOffset, format, bytesPerSample) {
    let monoSample = 0;

    for (let channel = 0; channel < format.channels; channel += 1) {
        const sampleOffset = frameOffset + channel * bytesPerSample;
        let value;

        if (format.bitsPerSample === 8) {
            value = (view.getUint8(sampleOffset) - 128) / 128;
        } else if (format.bitsPerSample === 16) {
            value = view.getInt16(sampleOffset, true) / 32768;
        } else if (format.bitsPerSample === 24) {
            value = view.getUint8(sampleOffset)
                | (view.getUint8(sampleOffset + 1) << 8)
                | (view.getUint8(sampleOffset + 2) << 16);
            if (value & 0x800000) value -= 0x1000000;
            value /= 8388608;
        } else {
            value = view.getInt32(sampleOffset, true) / 2147483648;
        }

        monoSample += value;
    }

    return monoSample / format.channels;
}

function decodeWav(input) {
    const parsed = parseWav(input);
    const samples = new Float32Array(parsed.frameCount);
    for (let frame = 0; frame < parsed.frameCount; frame += 1) {
        const frameOffset = parsed.dataOffset + frame * parsed.format.blockAlign;
        samples[frame] = decodeFrame(
            parsed.view,
            frameOffset,
            parsed.format,
            parsed.bytesPerSample
        );
    }

    return {
        samples,
        sampleRate: parsed.format.sampleRate,
        channels: parsed.format.channels
    };
}

async function decodeWavAsync(input, onProgress) {
    const parsed = parseWav(input);
    const samples = new Float32Array(parsed.frameCount);
    const chunkSize = 32768;

    for (let start = 0; start < parsed.frameCount; start += chunkSize) {
        const end = Math.min(parsed.frameCount, start + chunkSize);
        for (let frame = start; frame < end; frame += 1) {
            const frameOffset = parsed.dataOffset + frame * parsed.format.blockAlign;
            samples[frame] = decodeFrame(
                parsed.view,
                frameOffset,
                parsed.format,
                parsed.bytesPerSample
            );
        }
        if (onProgress) onProgress(end / parsed.frameCount);
        if (end < parsed.frameCount) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    }

    return {
        samples,
        sampleRate: parsed.format.sampleRate,
        channels: parsed.format.channels
    };
}

function createFftTables(size) {
    const reverse = new Uint32Array(size);
    const cosine = new Float64Array(size / 2);
    const sine = new Float64Array(size / 2);
    let bits = 0;

    while ((1 << bits) < size) bits += 1;
    for (let i = 0; i < size; i += 1) {
        let value = i;
        let reversed = 0;
        for (let bit = 0; bit < bits; bit += 1) {
            reversed = (reversed << 1) | (value & 1);
            value >>>= 1;
        }
        reverse[i] = reversed;
    }
    for (let i = 0; i < size / 2; i += 1) {
        const angle = (2 * Math.PI * i) / size;
        cosine[i] = Math.cos(angle);
        sine[i] = Math.sin(angle);
    }

    return { reverse, cosine, sine };
}

function transformFft(real, imaginary, tables) {
    const size = real.length;
    const { reverse, cosine, sine } = tables;

    for (let i = 0; i < size; i += 1) {
        const reversed = reverse[i];
        if (reversed > i) {
            const realValue = real[i];
            const imaginaryValue = imaginary[i];
            real[i] = real[reversed];
            imaginary[i] = imaginary[reversed];
            real[reversed] = realValue;
            imaginary[reversed] = imaginaryValue;
        }
    }

    for (let length = 2; length <= size; length *= 2) {
        const halfLength = length / 2;
        const tableStep = size / length;

        for (let start = 0; start < size; start += length) {
            for (let i = 0; i < halfLength; i += 1) {
                const tableIndex = i * tableStep;
                const even = start + i;
                const odd = even + halfLength;
                const oddReal = real[odd] * cosine[tableIndex]
                    + imaginary[odd] * sine[tableIndex];
                const oddImaginary = imaginary[odd] * cosine[tableIndex]
                    - real[odd] * sine[tableIndex];
                const evenReal = real[even];
                const evenImaginary = imaginary[even];

                real[even] = evenReal + oddReal;
                imaginary[even] = evenImaginary + oddImaginary;
                real[odd] = evenReal - oddReal;
                imaginary[odd] = evenImaginary - oddImaginary;
            }
        }
    }
}

function createOnsetContext(samples, sampleRate) {
    const frameSize = sampleRate <= 16000 ? 512 : 1024;
    const hopSize = sampleRate >= 32000 ? 512 : 256;
    const frameCount = Math.ceil(samples.length / hopSize);
    const window = new Float64Array(frameSize);
    const real = new Float64Array(frameSize);
    const imaginary = new Float64Array(frameSize);
    const previousMagnitude = new Float64Array(frameSize / 2 + 1);
    const flux = new Float64Array(frameCount);
    const tables = createFftTables(frameSize);

    for (let i = 0; i < frameSize; i += 1) {
        window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (frameSize - 1));
    }

    return { samples, frameSize, hopSize, frameCount, window, real, imaginary, previousMagnitude, flux, tables };
}

function processOnsetFrame(context, frame) {
    const { samples, frameSize, hopSize, window, real, imaginary, previousMagnitude, flux, tables } = context;
    const start = frame * hopSize;
    for (let i = 0; i < frameSize; i += 1) {
        const sampleIndex = start + i;
        real[i] = sampleIndex < samples.length ? samples[sampleIndex] * window[i] : 0;
        imaginary[i] = 0;
    }

    transformFft(real, imaginary, tables);

    let frameFlux = 0;
    for (let bin = 0; bin < previousMagnitude.length; bin += 1) {
        const magnitude = Math.log1p(Math.sqrt(
            real[bin] * real[bin] + imaginary[bin] * imaginary[bin]
        ));
        const increase = magnitude - previousMagnitude[bin];
        if (increase > 0) frameFlux += increase;
        previousMagnitude[bin] = magnitude;
    }
    flux[frame] = frameFlux;
}

function finishOnsetEnvelope(context) {
    const { frameCount, flux, hopSize } = context;
    const envelope = new Float64Array(frameCount);
    for (let i = 0; i < frameCount; i += 1) {
        const left = Math.max(0, i - 1);
        const right = Math.min(frameCount - 1, i + 1);
        envelope[i] = (flux[left] + flux[i] + flux[right]) / (right - left + 2);
    }

    return { envelope, hopSize };
}

function getOnsetEnvelope(samples, sampleRate) {
    const context = createOnsetContext(samples, sampleRate);
    for (let frame = 0; frame < context.frameCount; frame += 1) {
        processOnsetFrame(context, frame);
    }
    return finishOnsetEnvelope(context);
}

async function getOnsetEnvelopeAsync(samples, sampleRate, onProgress) {
    const context = createOnsetContext(samples, sampleRate);
    const chunkSize = 128;

    for (let start = 0; start < context.frameCount; start += chunkSize) {
        const end = Math.min(context.frameCount, start + chunkSize);
        for (let frame = start; frame < end; frame += 1) {
            processOnsetFrame(context, frame);
        }
        if (onProgress) onProgress(end / context.frameCount);
        if (end < context.frameCount) {
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    }

    return finishOnsetEnvelope(context);
}

function validateDetectionInput(samples, sampleRate, options) {
    if (!samples || typeof samples.length !== "number" || !samples.length) {
        throw new Error("Audio contains no samples.");
    }
    if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
        throw new Error("Audio sample rate is invalid.");
    }

    const settings = options || {};
    const sensitivity = settings.sensitivity === undefined ? 50 : settings.sensitivity;
    if (!Number.isFinite(sensitivity) || sensitivity < 0 || sensitivity > 100) {
        throw new Error("Sensitivity must be between 0 and 100.");
    }

    return sensitivity;
}

function findBeats(envelope, sampleRate, hopSize, sensitivity) {
    let maximum = 0;
    let mean = 0;
    for (let i = 0; i < envelope.length; i += 1) {
        if (envelope[i] > maximum) maximum = envelope[i];
        mean += envelope[i];
    }
    if (maximum <= 1e-8) throw new Error("No distinct beat pattern could be detected.");
    mean /= envelope.length;

    let totalEnergy = 0;
    const centered = new Float64Array(envelope.length);
    for (let i = 0; i < envelope.length; i += 1) {
        centered[i] = envelope[i] - mean;
        totalEnergy += centered[i] * centered[i];
    }
    if (totalEnergy <= 1e-10) throw new Error("No distinct beat pattern could be detected.");

    const framesPerSecond = sampleRate / hopSize;
    const minimumLag = Math.max(1, Math.floor((framesPerSecond * 60) / 200));
    const maximumLag = Math.min(
        envelope.length - 1,
        Math.ceil((framesPerSecond * 60) / 60)
    );
    let bestLag = 0;
    let bestScore = 0;

    for (let lag = minimumLag; lag <= maximumLag; lag += 1) {
        let correlation = 0;
        for (let i = 0; i + lag < centered.length; i += 1) {
            correlation += centered[i] * centered[i + lag];
        }
        const score = correlation / totalEnergy;
        if (score > bestScore) {
            bestScore = score;
            bestLag = lag;
        }
    }

    if (!bestLag || bestScore < 0.08) {
        throw new Error("No consistent beat pattern could be detected.");
    }

    let bestPhase = 0;
    let bestPhaseStrength = -1;
    for (let phase = 0; phase < bestLag; phase += 1) {
        let strength = 0;
        for (let i = phase; i < envelope.length; i += bestLag) {
            strength += envelope[i];
        }
        if (strength > bestPhaseStrength) {
            bestPhaseStrength = strength;
            bestPhase = phase;
        }
    }

    const minimumPeak = maximum * (0.1 + ((100 - sensitivity) / 100) * 0.3);
    const searchRadius = Math.max(1, Math.round(bestLag * 0.18));
    const beatIndices = [];

    for (let center = bestPhase - bestLag; center < envelope.length; center += bestLag) {
        const searchStart = Math.max(0, center - searchRadius);
        const searchEnd = Math.min(envelope.length - 1, center + searchRadius);
        if (center + searchRadius < 0) continue;

        let peakIndex = searchStart;
        for (let i = searchStart + 1; i <= searchEnd; i += 1) {
            if (envelope[i] > envelope[peakIndex]) peakIndex = i;
        }

        if (envelope[peakIndex] >= minimumPeak
            && (!beatIndices.length || peakIndex > beatIndices[beatIndices.length - 1])) {
            beatIndices.push(peakIndex);
        }
    }

    if (beatIndices.length < 3) {
        throw new Error("Too few clear beats were found to estimate a tempo.");
    }

    return {
        bpm: (60 * framesPerSecond) / bestLag,
        beatTimes: beatIndices.map((index) => (index * hopSize) / sampleRate),
        confidence: bestScore
    };
}

function detectBeats(samples, sampleRate, options) {
    const sensitivity = validateDetectionInput(samples, sampleRate, options);
    const { envelope, hopSize } = getOnsetEnvelope(samples, sampleRate);
    return findBeats(envelope, sampleRate, hopSize, sensitivity);
}

async function detectBeatsAsync(samples, sampleRate, options, onProgress) {
    const sensitivity = validateDetectionInput(samples, sampleRate, options);
    const { envelope, hopSize } = await getOnsetEnvelopeAsync(samples, sampleRate, onProgress);
    return findBeats(envelope, sampleRate, hopSize, sensitivity);
}

exports.decodeWav = decodeWav;
exports.decodeWavAsync = decodeWavAsync;
exports.detectBeats = detectBeats;
exports.detectBeatsAsync = detectBeatsAsync;
