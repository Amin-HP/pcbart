// Realistic material colours and KiCad-style layer colours.

export const MASK_COLORS = {
  green: '#0e5a34',
  blue: '#173f8a',
  black: '#151617',
  red: '#8c1d1d',
  purple: '#4a2a7a',
  white: '#e9e8e3',
  yellow: '#c8a21a',
};

export const FINISHES = {
  enig: '#dcb35c', // gold
  hasl: '#c7cbd0', // tin/silver
  bare: '#c9773f', // raw copper (OSP)
};

export const FR4 = '#c9b77d';
export const MASK_OPACITY = 0.88;
// How much lighter mask looks where copper sits under it.
export const COVERED_TINT = 0.2;

export const CAD = {
  edge: '#e2cf4a',
  copper: '#c83434',
  mask: '#b55ad8',
  silk: '#ece8c8',
  drill: '#8e959c',
  shape: '#3fd0e0',
};

// KiCad's colours for the bottom layers.
export const CAD_BOTTOM = {
  copper: '#4d7fc4',
  mask: '#2fc4b2',
  silk: '#e8b2a7',
};
