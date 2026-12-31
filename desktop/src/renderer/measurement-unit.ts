/** Display only. Raw unit identifiers stay intact in records and exports. */
const displayUnits = new Map([
  ["um", "µm"], ["μm", "µm"],
  ["um^2", "µm²"], ["um2", "µm²"], ["um²", "µm²"], ["mm^2", "mm²"], ["nm^2", "nm²"], ["m^2", "m²"],
  ["µm^2", "µm²"], ["μm^2", "µm²"], ["μm²", "µm²"],
  ["um^3", "µm³"], ["µm^3", "µm³"], ["μm^3", "µm³"], ["μm³", "µm³"],
  ["source-intensity", "source units"], ["source-intensity*pixel", "source units × px"],
  ["source-intensity*voxel", "source units × voxel"],
  ["pixel", "px"], ["pixel/s", "px/s"], ["um/s", "µm/s"],
  ["pixel^2", "px²"], ["pixel²", "px²"], ["pixel2", "px²"], ["px^2", "px²"],
  ["pixel^3", "px³"], ["pixel³", "px³"], ["pixel3", "px³"], ["px^3", "px³"],
]);

export const displayMeasurementUnit = (unit: string): string => displayUnits.get(unit.trim()) ?? unit;
