/** Physical properties of paper sheets. */
export interface PaperSpec {
  name: string;
  width: number; // m (short side)
  height: number; // m (long side)
  /** Areal density in kg/m^2 (80 g/m^2 = 0.080 kg/m^2). */
  grammage: number;
  /** Single-sheet thickness in m. */
  thickness: number;
}

export const PAPERS = {
  /** Standard office copy paper, ISO 216 A4, 80 g/m^2 (~0.1 mm). */
  a4: { name: 'A4 copy paper 80 g/m²', width: 0.21, height: 0.297, grammage: 0.08, thickness: 0.0001 },
  /** US Letter, 20 lb bond = 75 g/m^2. */
  letter: { name: 'US Letter 20 lb (75 g/m²)', width: 0.2159, height: 0.2794, grammage: 0.075, thickness: 0.0001 },
  /** Heavier A4 printer paper, 100 g/m^2. */
  a4Heavy: { name: 'A4 premium 100 g/m²', width: 0.21, height: 0.297, grammage: 0.1, thickness: 0.000125 },
  /** Thin origami paper, 15 cm square, ~60 g/m^2. */
  origami15: { name: 'Origami 15 cm (60 g/m²)', width: 0.15, height: 0.15, grammage: 0.06, thickness: 0.00007 },
} satisfies Record<string, PaperSpec>;
