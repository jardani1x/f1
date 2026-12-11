// Original circuit: "Costa Verde International Circuit" (fictional).
// Control points in metres, 2D plan view (x east, y north). Closed loop, driven in listed order.
// Game world maps plan (x, y) -> three.js (x, z = -y).
export const CIRCUIT = {
  name: 'Costa Verde International',
  shortName: 'COSTA VERDE',
  width: 13,            // asphalt width (m)
  kerbWidth: 1.4,
  wallOffset: 14,       // distance from road edge to barrier on straights (m)
  wallOffsetCorner: 22, // run-off on the outside of big corners
  points: [
    [0, 0], [300, 0], [600, 0], [850, 0],
    [960, 25], [1010, 110], [1015, 250], [1005, 360],           // T1 left, run north
    [965, 425], [1000, 490], [975, 560],                        // chicane
    [920, 660], [820, 740], [680, 785],                         // long left sweeper
    [450, 800], [220, 810], [80, 815],                          // back straight (west)
    [10, 800], [-10, 750], [30, 700],                           // hairpin
    [110, 640], [120, 560],                                     // right kink
    [60, 480], [-40, 430], [-90, 340],                          // esses
    [-60, 250], [-110, 160],
    [-160, 80], [-140, 20], [-70, 0],                           // final corner
  ],
  sectors: [0.33, 0.66], // sector split points as fraction of lap
};
