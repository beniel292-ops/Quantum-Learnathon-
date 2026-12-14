// Real-world placement in metres. The user stands at the origin looking down -Z.
// Y is up. Nothing here moves the camera.

/** Distance between neighbouring qubits on the board. */
export const QUBIT_SPACING = 0.15;
/** Board origin sits on the table top. */
export const TABLE_TOP_Y = 0.815;
export const TABLE_RADIUS = 0.42;
/** Centre of the table, an arm's length in front of the user. */
export const TABLE_Z = -0.6;
/** Board surface above the board origin (see models/board.ts). */
export const BOARD_SURFACE_Y = 0.0152;
/** Board side length. */
export const BOARD_SIZE = 0.48;
/** Height of a qubit core above the board surface (see models/qubit.ts). */
export const QUBIT_CORE_Y = 0.034;
/** Height of the link coupler centre above the board surface. */
export const LINK_Y = 0.009;

/** Scoreboard to the right, angled toward the user. */
export const SCOREBOARD = { pos: [0.62, 1.31, -0.62] as const, yaw: -0.62, w: 0.72, h: 0.46 };
/** Explanation below the scoreboard. */
export const EXPLAIN = { pos: [0.62, 0.89, -0.62] as const, yaw: -0.62, w: 0.72, h: 0.3 };
/** Agent loop ring behind the board. */
export const RING = { pos: [0, 1.34, -1.12] as const, radius: 0.22 };
/** Status pills above the ring. */
export const STATUS = { pos: [0, 1.7, -1.1] as const };
/** Control panel to the left (mode toggles, perf). */
export const CONTROLS = { pos: [-0.62, 1.2, -0.62] as const, yaw: 0.62, w: 0.4, h: 0.4 };
/** Performance overlay: just above the control panel, same angle, at eye level. */
export const PERF_PANEL = { pos: [-0.62, 1.575, -0.62] as const, yaw: 0.62, w: 0.4, h: 0.32 };
/** Circuit buttons sit in an arc on the front of the table. */
export const BUTTON_ARC = { radius: 0.35, spanDeg: 60 };

// ---------------------------------------------------------------- city
// The user stands on the roof of a tower in a life-size night city. The roof deck is
// the floor (y = 0, local-floor); the street is far below. Nothing here moves.

/** Street level, metres below the roof deck. */
export const STREET_Y = -45;
/** Roof deck of our building (x and z extents, metres). Front edge is ahead of the user. */
export const ROOF = { x0: -6.2, x1: 6.2, z0: -2.4, z1: 6.8 } as const;
/** City grid: block pitch, road width and sidewalk width (metres). */
export const BLOCK = 60;
export const ROAD = 16;
export const SIDEWALK = 3;
/** Centre line of the road along X just in front of our building, and of a road along Z. */
export const ROAD_Z0 = ROOF.z0 - SIDEWALK - ROAD / 2;
export const ROAD_X0 = BLOCK / 2;
/** Lower building across the street with the live billboard standing on its roof (base on the street). */
export const BILLBOARD_BUILDING = { x: 0, z: -46, w: 34, d: 30, h: 39 } as const;
/** Billboard screen: centre (y relative to our roof deck), size. Faces the user (+Z). */
export const BILLBOARD = { x: 0, y: 14.5, z: BILLBOARD_BUILDING.z + BILLBOARD_BUILDING.d / 2 - 3.5, w: 20, h: 7 } as const;
/** Height of the billboard's legs: from the building's roof up to the catwalk under the screen. */
export const BILLBOARD_LEGS = BILLBOARD.y - BILLBOARD.h / 2 - 1.65 - (STREET_Y + BILLBOARD_BUILDING.h);
