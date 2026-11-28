const BEAT_MARKER_TAG = "Beat Marker";
const TIME_EPSILON = 1e-7;

function mapBeatsToSequence(beatTimes, clip, interval) {
    if (!Number.isFinite(clip.startSeconds)
        || !Number.isFinite(clip.inPointSeconds)
        || !Number.isFinite(clip.outPointSeconds)
        || clip.outPointSeconds < clip.inPointSeconds) {
        throw new Error("Premiere returned invalid clip timing information.");
    }

    const speed = Math.abs(clip.speed);
    if (!Number.isFinite(speed) || speed === 0) {
        throw new Error("The selected clip has an unsupported playback speed.");
    }

    const stride = interval === "two-beats" ? 2 : interval === "bar" ? 4 : 1;
    const reverse = !!clip.reversed || clip.speed < 0;
    const mapped = [];
    let clipBeatIndex = 0;

    for (let beatIndex = 0; beatIndex < beatTimes.length; beatIndex += 1) {
        const sourceTime = beatTimes[beatIndex];
        if (sourceTime < clip.inPointSeconds - TIME_EPSILON
            || sourceTime > clip.outPointSeconds + TIME_EPSILON) {
            continue;
        }

        const keepBeat = clipBeatIndex % stride === 0;
        clipBeatIndex += 1;
        if (!keepBeat) continue;

        const elapsed = reverse
            ? clip.outPointSeconds - sourceTime
            : sourceTime - clip.inPointSeconds;
        if (elapsed < -TIME_EPSILON) continue;

        mapped.push({ timeSeconds: clip.startSeconds + Math.max(0, elapsed) / speed });
    }

    mapped.sort((left, right) => left.timeSeconds - right.timeSeconds);
    return mapped.map((marker, index) => ({ ...marker, name: `Beat ${index + 1}` }));
}

function getMarkerGuid(marker) {
    const guid = marker && marker.guid;
    return guid == null ? null : guid.toString();
}

async function addSequenceMarkers(premiere, project, sequence, clip, beatTimes, options) {
    const settings = options || {};
    const markerColor = premiere.Constants.MarkerColor;
    const colorIndex = markerColor && markerColor[String(settings.color || "green").toUpperCase()];
    if (!Number.isFinite(colorIndex)) {
        throw new Error("The selected marker color is not supported by this Premiere version.");
    }

    const plannedMarkers = mapBeatsToSequence(beatTimes, clip, settings.interval);
    if (!plannedMarkers.length) {
        throw new Error("No detected beats fall inside the selected clip's source in/out points.");
    }

    const markers = await premiere.Markers.getMarkers(sequence);
    const existingMarkers = markers.getMarkers();
    const existingGuids = new Set(existingMarkers
        .map(getMarkerGuid)
        .filter((guid) => guid !== null));
    const existingMarkerReferences = new Set(existingMarkers);
    const existingBeatMarkerCount = existingMarkers.filter(
        (marker) => marker.getComments() === BEAT_MARKER_TAG
    ).length;
    const oldBeatMarkers = settings.clearOld
        ? existingMarkers.filter((marker) => marker.getComments() === BEAT_MARKER_TAG)
        : [];
    const zeroDuration = premiere.TickTime.createWithSeconds(0);

    const transactionSucceeded = project.executeTransaction((compoundAction) => {
        oldBeatMarkers.forEach((marker) => {
            compoundAction.addAction(markers.createRemoveMarkerAction(marker));
        });
        plannedMarkers.forEach((marker) => {
            compoundAction.addAction(markers.createAddMarkerAction(
                marker.name,
                premiere.Marker.MARKER_TYPE_COMMENT,
                premiere.TickTime.createWithSeconds(marker.timeSeconds),
                zeroDuration,
                BEAT_MARKER_TAG
            ));
        });
    }, "Add Beat Marker Markers");

    if (!transactionSucceeded) {
        throw new Error("Premiere could not add markers to the active sequence.");
    }

    const resultingMarkers = markers.getMarkers();
    let createdMarkers = resultingMarkers.filter((marker) => {
        if (marker.getComments() !== BEAT_MARKER_TAG) return false;
        const guid = getMarkerGuid(marker);
        return guid === null
            ? !existingMarkerReferences.has(marker)
            : !existingGuids.has(guid);
    });

    if (createdMarkers.length !== plannedMarkers.length) {
        const beatMarkers = resultingMarkers.filter(
            (marker) => marker.getComments() === BEAT_MARKER_TAG
        );
        if (settings.clearOld && beatMarkers.length === plannedMarkers.length) {
            createdMarkers = beatMarkers;
        } else if (existingGuids.size === 0
            && beatMarkers.length === existingBeatMarkerCount + plannedMarkers.length) {
            createdMarkers = beatMarkers.slice(existingBeatMarkerCount);
        }
    }

    if (createdMarkers.length !== plannedMarkers.length) {
        throw new Error("Premiere added an unexpected number of Beat Marker markers.");
    }

    const colorTransactionSucceeded = project.executeTransaction((compoundAction) => {
        createdMarkers.forEach((marker) => {
            compoundAction.addAction(marker.createSetColorByIndexAction(colorIndex));
        });
    }, "Set Beat Marker Color");

    if (!colorTransactionSucceeded) {
        throw new Error("Markers were added, but Premiere could not apply the selected marker color.");
    }

    return {
        markerCount: createdMarkers.length,
        markerTimes: plannedMarkers.map((marker) => marker.timeSeconds)
    };
}

exports.addSequenceMarkers = addSequenceMarkers;
exports.mapBeatsToSequence = mapBeatsToSequence;
