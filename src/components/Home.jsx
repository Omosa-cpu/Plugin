import React, { useEffect, useState } from "react";

import { WC } from "./WC.jsx";
import { detectBeatsAsync } from "../beatDetect";
import { getSelectedAudioSourceClip, readSelectedAudio } from "../premiereClip";
import { addSequenceMarkers } from "../premiereMarkers";

import "./Home.css";

const premierepro = require("premierepro");
const uxp = require("uxp");

export const Home = () => {
    const [isRunning, setIsRunning] = useState(false);
    const [progress, setProgress] = useState(0);
    const [progressText, setProgressText] = useState("");
    const [result, setResult] = useState(null);
    const [selectedClip, setSelectedClip] = useState(null);
    const [error, setError] = useState("");
    const [isRefreshing, setIsRefreshing] = useState(false);
    const [sensitivity, setSensitivity] = useState(50);
    const [markerInterval, setMarkerInterval] = useState("beat");
    const [color, setColor] = useState("green");
    const [clearOldMarkers, setClearOldMarkers] = useState(true);

    const refreshSelectedClip = async () => {
        setIsRefreshing(true);
        setError("");
        setResult(null);

        try {
            const clip = await getSelectedAudioSourceClip(premierepro);
            setSelectedClip({ name: clip.name, mediaPath: clip.mediaPath });
        } catch (refreshError) {
            setSelectedClip(null);
            setError(refreshError.message);
        } finally {
            setIsRefreshing(false);
        }
    };

    useEffect(() => {
        refreshSelectedClip();
    }, []);

    const handleDetect = () => {
        if (isRunning) return;
        setResult(null);
        setError("");
        setProgress(0);
        setProgressText("Reading selected audio file...");
        setIsRunning(true);

        readSelectedAudio(premierepro, uxp, (ratio, stage) => {
            setProgress(ratio > 0 ? Math.max(1, Math.round(ratio * 30)) : 0);
            if (stage) setProgressText(stage);
        })
            .then((source) => {
                setSelectedClip({ name: source.name, mediaPath: source.mediaPath });
                setProgress(35);
                setProgressText("Detecting beats...");
                return detectBeatsAsync(
                    source.samples,
                    source.sampleRate,
                    { sensitivity },
                    (ratio) => setProgress(35 + Math.round(ratio * 45))
                ).then((detection) => {
                    setProgress(85);
                    setProgressText("Adding sequence markers...");
                    return addSequenceMarkers(
                        premierepro,
                        source.project,
                        source.sequence,
                        source,
                        detection.beatTimes,
                        {
                            interval: markerInterval,
                            color,
                            clearOld: clearOldMarkers
                        }
                    ).then((markerResult) => ({ detection, markerResult }));
                });
            })
            .then(({ detection, markerResult }) => {
                setProgress(100);
                setResult({
                    bpm: detection.bpm,
                    markerCount: markerResult.markerCount
                });
            })
            .catch((actionError) => {
                setSelectedClip(null);
                setError(actionError.message);
                console.error("Beat Marker operation failed:", actionError);
            })
            .finally(() => setIsRunning(false));
    };

    return (
        <WC className="beat-marker">
            <header className="beat-marker__header">
                <div className="beat-marker__brand-mark" aria-hidden="true">B</div>
                <div>
                    <h1>Beat Marker</h1>
                    <p className="beat-marker__subtitle">Sync your sequence to the beat</p>
                </div>
            </header>

            <section className="beat-marker__selection" aria-live="polite">
                <span className="beat-marker__eyebrow">SELECTED TIMELINE CLIP</span>
                <span className="beat-marker__clip-name">
                    {selectedClip ? selectedClip.name : "No audio-bearing clip selected"}
                </span>
                {selectedClip && (
                    <span className="beat-marker__hint">
                        Source: {selectedClip.mediaPath.split(/[\\/]/).pop()}
                    </span>
                )}
                <button
                    className="beat-marker__refresh"
                    type="button"
                    onClick={refreshSelectedClip}
                    disabled={isRefreshing || isRunning}
                >
                    {isRefreshing ? "Refreshing..." : "Refresh"}
                </button>
            </section>

            <button
                className="beat-marker__primary"
                type="button"
                onClick={handleDetect}
                disabled={isRunning || isRefreshing}
            >
                {isRunning ? "Detecting beats..." : "Auto Detect & Add Markers"}
            </button>

            {isRunning && (
                <div className="beat-marker__progress" aria-live="polite">
                    <div className="beat-marker__progress-copy">
                        <span>{progressText}</span>
                        <span>{progress}%</span>
                    </div>
                    <progress max="100" value={progress} aria-label="Beat detection progress" />
                </div>
            )}

            {result && (
                <div className="beat-marker__result" role="status">
                    <strong>Beat markers added</strong>
                    <span>{result.bpm.toFixed(1)} BPM, {result.markerCount} markers</span>
                </div>
            )}

            {error && <div className="beat-marker__error" role="alert">{error}</div>}

            <p className="beat-marker__hint beat-marker__format-note">
                Supports PCM WAV and MP3, plus formats this UXP host can decode (MP4/AAC support varies).
            </p>

            <details className="beat-marker__advanced">
                <summary>Advanced</summary>
                <div className="beat-marker__options">
                    <label className="beat-marker__field">
                        <span>Sensitivity <output>{sensitivity}</output></span>
                        <input
                            type="range"
                            min="0"
                            max="100"
                            value={sensitivity}
                            onChange={(event) => setSensitivity(Number(event.target.value))}
                        />
                    </label>

                    <label className="beat-marker__field">
                        <span>Marker interval</span>
                        <select value={markerInterval} onChange={(event) => setMarkerInterval(event.target.value)}>
                            <option value="beat">Every beat</option>
                            <option value="two-beats">Every 2nd beat</option>
                            <option value="bar">Every bar (4 beats)</option>
                        </select>
                    </label>

                    <label className="beat-marker__field">
                        <span>Marker color</span>
                        <select value={color} onChange={(event) => setColor(event.target.value)}>
                            <option value="green">Green</option>
                            <option value="blue">Blue</option>
                            <option value="cyan">Cyan</option>
                            <option value="yellow">Yellow</option>
                            <option value="red">Red</option>
                            <option value="orange">Orange</option>
                        </select>
                    </label>

                    <label className="beat-marker__checkbox">
                        <input
                            type="checkbox"
                            checked={clearOldMarkers}
                            onChange={(event) => setClearOldMarkers(event.target.checked)}
                        />
                        <span>Clear old Beat Marker markers first</span>
                    </label>
                </div>
            </details>
        </WC>
    );
};
