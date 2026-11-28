const assert = require("assert");

const { addSequenceMarkers, mapBeatsToSequence } = require("../src/premiereMarkers");

function createMockPremiere(initialMarkers, omitGuid) {
    let nextGuid = 1;
    const markers = initialMarkers || [];
    const labels = [];
    const markerApi = {
        getMarkers: () => markers,
        createRemoveMarkerAction: (marker) => ({
            apply: () => markers.splice(markers.indexOf(marker), 1)
        }),
        createAddMarkerAction: (name, type, start, duration, comments) => ({
            apply: () => {
                const marker = {
                    name,
                    type,
                    start,
                    duration,
                    comments,
                    color: null,
                    getComments() {
                        return this.comments;
                    },
                    createSetColorByIndexAction(colorIndex) {
                        return { apply: () => { this.color = colorIndex; } };
                    }
                };
                if (!omitGuid) {
                    marker.guid = { toString: () => `new-${nextGuid++}` };
                }
                markers.push(marker);
            }
        })
    };
    const project = {
        executeTransaction: (callback, label) => {
            const actions = [];
            callback({
                addAction: (action) => {
                    actions.push(action);
                    return true;
                }
            });
            actions.forEach((action) => action.apply());
            labels.push(label);
            return true;
        }
    };
    const premiere = {
        Constants: {
            MarkerColor: {
                GREEN: 0,
                RED: 1,
                ORANGE: 2,
                YELLOW: 3,
                BLUE: 4,
                CYAN: 5
            }
        },
        Marker: { MARKER_TYPE_COMMENT: "Comment" },
        Markers: { getMarkers: async () => markerApi },
        TickTime: { createWithSeconds: (seconds) => ({ seconds }) }
    };

    return { premiere, project, markers, labels };
}

async function run() {
    const clip = {
        startSeconds: 10,
        inPointSeconds: 2,
        outPointSeconds: 6,
        speed: 2,
        reversed: false
    };
    const beats = [0, 1, 2, 2.5, 3, 4, 5, 6, 6.1];

    const everyBeat = mapBeatsToSequence(beats, clip, "beat");
    assert.deepStrictEqual(
        everyBeat.map((marker) => marker.timeSeconds),
        [10, 10.25, 10.5, 11, 11.5, 12]
    );
    const everySecond = mapBeatsToSequence(beats, clip, "two-beats");
    assert.deepStrictEqual(
        everySecond.map((marker) => marker.timeSeconds),
        [10, 10.5, 11.5]
    );
    const everyBar = mapBeatsToSequence(beats, clip, "bar");
    assert.deepStrictEqual(
        everyBar.map((marker) => marker.timeSeconds),
        [10, 11.5]
    );

    const reversed = mapBeatsToSequence(beats, {
        startSeconds: 10,
        inPointSeconds: 2,
        outPointSeconds: 6,
        speed: 2,
        reversed: true
    }, "beat");
    assert.deepStrictEqual(
        reversed.map((marker) => marker.timeSeconds),
        [10, 10.5, 11, 11.5, 11.75, 12]
    );

    const oldBeatMarker = {
        guid: { toString: () => "old-beat" },
        getComments: () => "Beat Marker"
    };
    const unrelatedMarker = {
        guid: { toString: () => "unrelated" },
        getComments: () => "User marker"
    };
    const mock = createMockPremiere([oldBeatMarker, unrelatedMarker]);
    const result = await addSequenceMarkers(
        mock.premiere,
        mock.project,
        {},
        clip,
        beats,
        { interval: "two-beats", color: "blue", clearOld: true }
    );

    assert.strictEqual(result.markerCount, 3);
    assert.deepStrictEqual(result.markerTimes, [10, 10.5, 11.5]);
    assert.strictEqual(mock.markers.includes(oldBeatMarker), false);
    assert.strictEqual(mock.markers.includes(unrelatedMarker), true);
    assert.deepStrictEqual(mock.markers.slice(1).map((marker) => marker.name), [
        "Beat 1",
        "Beat 2",
        "Beat 3"
    ]);
    assert(mock.markers.slice(1).every((marker) => marker.color === 4));
    assert.deepStrictEqual(mock.labels, ["Add Beat Marker Markers", "Set Beat Marker Color"]);

    const markerWithoutGuid = {
        getComments: () => "Beat Marker"
    };
    const missingGuidMock = createMockPremiere([markerWithoutGuid], true);
    const missingGuidResult = await addSequenceMarkers(
        missingGuidMock.premiere,
        missingGuidMock.project,
        {},
        clip,
        beats,
        { interval: "two-beats", color: "blue", clearOld: true }
    );
    assert.strictEqual(missingGuidResult.markerCount, 3);
    assert.strictEqual(missingGuidMock.markers.includes(markerWithoutGuid), false);
    assert.strictEqual(missingGuidMock.markers.length, 3);

    console.log("Sequence time mapping and marker transaction tests passed.");
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
