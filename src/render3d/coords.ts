import { WORLD_SIZE } from '../game/config';

// Simularea lucrează pe un plan 2D (x, y). În 3D, planul ei devine solul:
// x din simulare → X în 3D, y din simulare → Z în 3D, iar înălțimea e Y.
// Centrul hărții e în originea scenei.

export const HALF = WORLD_SIZE / 2;

export const wx = (x: number): number => x - HALF;
export const wz = (y: number): number => y - HALF;
