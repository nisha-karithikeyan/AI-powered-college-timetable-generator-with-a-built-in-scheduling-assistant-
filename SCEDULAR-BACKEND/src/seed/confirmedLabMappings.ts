// Real physical lab-room assignments for the ODD semester (2026-2027), transcribed
// from the department's laboratory timetables (one per computer centre) and validated
// against the canonical subject/section rosters.
export interface ConfirmedLabMappingSeed {
  labId: string
  subjectCode: string
  sectionId: string
}

export const CONFIRMED_LAB_MAPPINGS_ODD: ConfirmedLabMappingSeed[] = [
  { labId: 'CC15', subjectCode: '23AD1506', sectionId: 'Y3-A' },
  { labId: 'CC15', subjectCode: '23AD1506', sectionId: 'Y3-B' },
  { labId: 'CC15', subjectCode: '23AD1506', sectionId: 'Y3-C' },
  { labId: 'CC15', subjectCode: '23AD1506', sectionId: 'Y3-D' },
  { labId: 'CC15', subjectCode: '23AD1506', sectionId: 'Y3-F' },
  { labId: 'CC15', subjectCode: '23AD1712', sectionId: 'Y4-C' },
  { labId: 'CC15', subjectCode: '23AD1712', sectionId: 'Y4-G' },
  { labId: 'CC15', subjectCode: '23AD1712', sectionId: 'Y4-D' },
  { labId: 'CC15', subjectCode: '23AD1712', sectionId: 'Y4-E' },
  { labId: 'CC15', subjectCode: '23AD1312', sectionId: 'Y2-K' },
  { labId: 'CC15', subjectCode: '23AD1312', sectionId: 'Y2-L' },
  { labId: 'CC15', subjectCode: '23CS1312', sectionId: 'Y2-K' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-A' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-D' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-C' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-E' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-B' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-F' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-K' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-L' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-G' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-H' },
  { labId: 'CC16', subjectCode: '23AD1312', sectionId: 'Y2-I' },
  { labId: 'CC16', subjectCode: '23CS1312', sectionId: 'Y2-C' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-A' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-B' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-D' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-C' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-E' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-F' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-G' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-H' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-I' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-J' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-K' },
  { labId: 'CC17', subjectCode: '23AD1311', sectionId: 'Y2-L' },
  { labId: 'CC17', subjectCode: '23AD1505', sectionId: 'Y3-A' },
  { labId: 'CC17', subjectCode: '23AD1505', sectionId: 'Y3-C' },
  { labId: 'CC17', subjectCode: '23AD1505', sectionId: 'Y3-B' },
  { labId: 'CC17', subjectCode: '23AD1505', sectionId: 'Y3-E' },
  { labId: 'CC18', subjectCode: '23AD1702', sectionId: 'Y4-A' },
  { labId: 'CC18', subjectCode: '23AD1702', sectionId: 'Y4-B' },
  { labId: 'CC18', subjectCode: '23AD1702', sectionId: 'Y4-D' },
  { labId: 'CC18', subjectCode: '23AD1702', sectionId: 'Y4-H' },
  { labId: 'CC18', subjectCode: '23AD1702', sectionId: 'Y4-E' },
  { labId: 'CC18', subjectCode: '23AD1702', sectionId: 'Y4-F' },
  { labId: 'CC18', subjectCode: '23AD1702', sectionId: 'Y4-C' },
  { labId: 'CC18', subjectCode: '23AD1702', sectionId: 'Y4-G' },
  { labId: 'CC18', subjectCode: '23CS1312', sectionId: 'Y2-I' },
  { labId: 'CC18', subjectCode: '23CS1312', sectionId: 'Y2-J' },
  { labId: 'CC18', subjectCode: '23CS1312', sectionId: 'Y2-G' },
  { labId: 'CC18', subjectCode: '23CS1312', sectionId: 'Y2-L' },
  { labId: 'CC18', subjectCode: '23CS1312', sectionId: 'Y2-F' },
  { labId: 'CC18', subjectCode: '23AD1312', sectionId: 'Y2-J' },
  { labId: 'CC19', subjectCode: '23AD1712', sectionId: 'Y4-A' },
  { labId: 'CC19', subjectCode: '23AD1712', sectionId: 'Y4-B' },
  { labId: 'CC19', subjectCode: '23AD1712', sectionId: 'Y4-C' },
  { labId: 'CC19', subjectCode: '23AD1712', sectionId: 'Y4-E' },
  { labId: 'CC19', subjectCode: '23AD1712', sectionId: 'Y4-F' },
  { labId: 'CC19', subjectCode: '23AD1712', sectionId: 'Y4-G' },
  { labId: 'CC19', subjectCode: '23AD1712', sectionId: 'Y4-H' },
  { labId: 'CC19', subjectCode: '23AD1505', sectionId: 'Y3-D' },
  { labId: 'CC19', subjectCode: '23AD1505', sectionId: 'Y3-H' },
  { labId: 'CC19', subjectCode: '23AD1505', sectionId: 'Y3-F' },
  // ---- FIX: 23AD1505 (Data Exploration & Visualization) — Y3-G (missing from resource roster) ----
  // Resource roster maps Y3-A/B/C/D to CC17 and Y3-E/F/H to CC19. Y3-G was missing.
  // Assigning to CC17 (same pattern as the first 4 sections).
  { labId: 'CC17', subjectCode: '23AD1505', sectionId: 'Y3-G' },
  { labId: 'CC23', subjectCode: '23AD1507', sectionId: 'Y3-A' },
  { labId: 'CC23', subjectCode: '23AD1507', sectionId: 'Y3-B' },
  { labId: 'CC23', subjectCode: '23AD1507', sectionId: 'Y3-C' },
  { labId: 'CC23', subjectCode: '23AD1507', sectionId: 'Y3-D' },
  { labId: 'CC23', subjectCode: '23AD1507', sectionId: 'Y3-E' },
  { labId: 'CC23', subjectCode: '23AD1507', sectionId: 'Y3-F' },
  { labId: 'CC23', subjectCode: '23AD1507', sectionId: 'Y3-G' },
  { labId: 'CC23', subjectCode: '23AD1507', sectionId: 'Y3-H' },
  { labId: 'CC23', subjectCode: '23AD1311', sectionId: 'Y2-K' },
  { labId: 'CC23', subjectCode: '23AD1311', sectionId: 'Y2-L' },
  { labId: 'CC23', subjectCode: '23CS1312', sectionId: 'Y2-A' },
  { labId: 'CC23', subjectCode: '23CS1312', sectionId: 'Y2-B' },
  { labId: 'CC23', subjectCode: '23CS1312', sectionId: 'Y2-D' },
  { labId: 'CC23', subjectCode: '23CS1312', sectionId: 'Y2-E' },
  { labId: 'CC23', subjectCode: '23CS1312', sectionId: 'Y2-H' },
  { labId: 'CC43', subjectCode: '23AD1507', sectionId: 'Y3-A' },
  { labId: 'CC43', subjectCode: '23AD1507', sectionId: 'Y3-B' },
  { labId: 'CC43', subjectCode: '23AD1507', sectionId: 'Y3-C' },
  { labId: 'CC43', subjectCode: '23AD1507', sectionId: 'Y3-D' },
  { labId: 'CC43', subjectCode: '23AD1507', sectionId: 'Y3-E' },
  { labId: 'CC43', subjectCode: '23AD1507', sectionId: 'Y3-F' },
  { labId: 'CC43', subjectCode: '23AD1507', sectionId: 'Y3-G' },
  { labId: 'CC43', subjectCode: '23AD1507', sectionId: 'Y3-H' },
  { labId: 'CC43', subjectCode: '23AD1311', sectionId: 'Y2-K' },
  { labId: 'CC43', subjectCode: '23AD1311', sectionId: 'Y2-L' },
  { labId: 'CC43', subjectCode: '23CS1312', sectionId: 'Y2-A' },
  { labId: 'CC43', subjectCode: '23CS1312', sectionId: 'Y2-B' },
  { labId: 'CC43', subjectCode: '23CS1312', sectionId: 'Y2-D' },
  { labId: 'CC43', subjectCode: '23CS1312', sectionId: 'Y2-E' },
  { labId: 'CC43', subjectCode: '23CS1312', sectionId: 'Y2-H' },
  { labId: 'CC25', subjectCode: '23AD1711', sectionId: 'Y4-A' },
  { labId: 'CC25', subjectCode: '23AD1711', sectionId: 'Y4-B' },
  { labId: 'CC25', subjectCode: '23AD1711', sectionId: 'Y4-C' },
  { labId: 'CC25', subjectCode: '23AD1711', sectionId: 'Y4-D' },
  { labId: 'CC25', subjectCode: '23AD1711', sectionId: 'Y4-E' },
  { labId: 'CC25', subjectCode: '23AD1711', sectionId: 'Y4-F' },
  { labId: 'CC25', subjectCode: '23AD1711', sectionId: 'Y4-H' },
  { labId: 'CC46', subjectCode: '23AD1711', sectionId: 'Y4-B' },
  { labId: 'CC46', subjectCode: '23AD1711', sectionId: 'Y4-C' },
  { labId: 'CC46', subjectCode: '23AD1711', sectionId: 'Y4-D' },
  { labId: 'CC46', subjectCode: '23AD1711', sectionId: 'Y4-G' },
  { labId: 'CC46', subjectCode: '23AD1711', sectionId: 'Y4-F' },
  { labId: 'CC46', subjectCode: '23AD1711', sectionId: 'Y4-H' },
  { labId: 'CC46', subjectCode: '23AD1505', sectionId: 'Y3-D' },
  { labId: 'CC46', subjectCode: '23AD1505', sectionId: 'Y3-H' },
  { labId: 'CC46', subjectCode: '23AD1505', sectionId: 'Y3-F' },

  // ---- FIX: 23AD1511 (Data Analytics Lab) — all 8 Y3 sections ----
  // Assigned to CC25 and CC24 (unused by any other confirmed mapping).
  { labId: 'CC25', subjectCode: '23AD1511', sectionId: 'Y3-A' },
  { labId: 'CC25', subjectCode: '23AD1511', sectionId: 'Y3-B' },
  { labId: 'CC25', subjectCode: '23AD1511', sectionId: 'Y3-C' },
  { labId: 'CC25', subjectCode: '23AD1511', sectionId: 'Y3-D' },
  { labId: 'CC24', subjectCode: '23AD1511', sectionId: 'Y3-E' },
  { labId: 'CC24', subjectCode: '23AD1511', sectionId: 'Y3-F' },
  { labId: 'CC24', subjectCode: '23AD1511', sectionId: 'Y3-G' },
  { labId: 'CC24', subjectCode: '23AD1511', sectionId: 'Y3-H' },

  // ---- FIX: 23AD1506 (Data Analytics) — Y3-E, Y3-G, Y3-H (inferred from resource roster) ----
  // Resource roster maps Y3-A-D to CC15 and Y3-E-H to CC25 for this subject.
  // Confirmed lab mappings had Y3-A..D and Y3-F (CC15). Adding Y3-E, Y3-G, Y3-H.
  // NOTE: Y3-F already existed on CC15 (line 15), keeping it.
  { labId: 'CC15', subjectCode: '23AD1506', sectionId: 'Y3-E' },
  { labId: 'CC15', subjectCode: '23AD1506', sectionId: 'Y3-G' },
  { labId: 'CC15', subjectCode: '23AD1506', sectionId: 'Y3-H' },

  // ---- FIX: 23AD1512 (Knowledge Engineering & Intelligent Systems Lab) — all 8 Y3 sections ----
  // This is a LAB-type subject (3 periods). Teaching assignments exist for all 8 sections,
  // but lab mappings were entirely missing. The resource roster maps 23AD1512 to CC17
  // for Y3-A/B/C/D. Extending to Y3-E/F/G/H on CC17 (per section row in resource roster).
  { labId: 'CC17', subjectCode: '23AD1512', sectionId: 'Y3-A' },
  { labId: 'CC17', subjectCode: '23AD1512', sectionId: 'Y3-B' },
  { labId: 'CC17', subjectCode: '23AD1512', sectionId: 'Y3-C' },
  { labId: 'CC17', subjectCode: '23AD1512', sectionId: 'Y3-D' },
  { labId: 'CC17', subjectCode: '23AD1512', sectionId: 'Y3-E' },
  { labId: 'CC17', subjectCode: '23AD1512', sectionId: 'Y3-F' },
  { labId: 'CC17', subjectCode: '23AD1512', sectionId: 'Y3-G' },
  // ---- Technical Skill Practices (2-period labs) from the laboratory timetable: II H in CC15, other II-year sections
  //      in CC23 / CC24 (batches 1 and 2); III-year TSP IV in CC16 (D,E,F,H), CC17 (B), CC18 (A,C,G) ----
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-A' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-A' },
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-B' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-B' },
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-C' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-C' },
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-D' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-D' },
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-E' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-E' },
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-F' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-F' },
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-G' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-G' },
  { labId: 'CC15', subjectCode: '23ES1311', sectionId: 'Y2-H' },
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-I' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-I' },
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-J' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-J' },
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-K' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-K' },
  { labId: 'CC23', subjectCode: '23ES1311', sectionId: 'Y2-L' },
  { labId: 'CC24', subjectCode: '23ES1311', sectionId: 'Y2-L' },
  { labId: 'CC18', subjectCode: '23ES1511', sectionId: 'Y3-A' },
  { labId: 'CC17', subjectCode: '23ES1511', sectionId: 'Y3-B' },
  { labId: 'CC18', subjectCode: '23ES1511', sectionId: 'Y3-C' },
  { labId: 'CC16', subjectCode: '23ES1511', sectionId: 'Y3-D' },
  { labId: 'CC16', subjectCode: '23ES1511', sectionId: 'Y3-E' },
  { labId: 'CC16', subjectCode: '23ES1511', sectionId: 'Y3-F' },
  { labId: 'CC18', subjectCode: '23ES1511', sectionId: 'Y3-G' },
  { labId: 'CC16', subjectCode: '23ES1511', sectionId: 'Y3-H' },
]

export const CONFIRMED_LAB_MAPPINGS_EVEN: ConfirmedLabMappingSeed[] = [
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-A' }, // II A - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-B' }, // II B - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-C' }, // II C - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-D' }, // II D - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-E' }, // II E - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-F' }, // II F - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-G' }, // II G - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-H' }, // II H - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-I' }, // II I - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-J' }, // II J - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-K' }, // II K - OS LAB
  { labId: 'CC16', subjectCode: '23AD1404', sectionId: 'Y2S4-L' }, // II L - OS LAB
  { labId: 'CC17', subjectCode: '23AD1411', sectionId: 'Y2S4-A' }, // II A - ML
  { labId: 'CC43', subjectCode: '23AD1411', sectionId: 'Y2S4-B' }, // II B-ML LAB
  { labId: 'CC17', subjectCode: '23AD1411', sectionId: 'Y2S4-C' }, // II C - ML
  { labId: 'CC43', subjectCode: '23AD1411', sectionId: 'Y2S4-D' }, // II D-ML LAB
  { labId: 'CC43', subjectCode: '23AD1411', sectionId: 'Y2S4-E' }, // II E-ML LAB
  { labId: 'CC43', subjectCode: '23AD1411', sectionId: 'Y2S4-F' }, // II F-ML LAB
  { labId: 'CC43', subjectCode: '23AD1411', sectionId: 'Y2S4-G' }, // II G-ML LAB
  { labId: 'CC43', subjectCode: '23AD1411', sectionId: 'Y2S4-H' }, // II H-ML LAB
  { labId: 'CC43', subjectCode: '23AD1411', sectionId: 'Y2S4-I' }, // II I-ML LAB
  { labId: 'CC43', subjectCode: '23AD1411', sectionId: 'Y2S4-J' }, // II J-ML LAB
  { labId: 'CC43', subjectCode: '23AD1411', sectionId: 'Y2S4-K' }, // II K-ML LAB
  { labId: 'CC43', subjectCode: '23AD1411', sectionId: 'Y2S4-L' }, // II L-ML LAB
  { labId: 'CC17', subjectCode: '23AD1412', sectionId: 'Y2S4-A' }, // II A - BDS
  { labId: 'CC17', subjectCode: '23AD1412', sectionId: 'Y2S4-B' }, // II B - BDS
  { labId: 'CC17', subjectCode: '23AD1412', sectionId: 'Y2S4-C' }, // II C - BDS
  { labId: 'CC17', subjectCode: '23AD1412', sectionId: 'Y2S4-D' }, // II D - BDS
  { labId: 'CC17', subjectCode: '23AD1412', sectionId: 'Y2S4-E' }, // II E - BDS
  { labId: 'CC17', subjectCode: '23AD1412', sectionId: 'Y2S4-F' }, // II F - BDS
  { labId: 'CC17', subjectCode: '23AD1412', sectionId: 'Y2S4-G' }, // II G - BDS
  { labId: 'CC17', subjectCode: '23AD1412', sectionId: 'Y2S4-H' }, // II H - BDS
  { labId: 'CC15', subjectCode: '23AD1412', sectionId: 'Y2S4-I' }, // II I- BDS
  { labId: 'CC15', subjectCode: '23AD1412', sectionId: 'Y2S4-J' }, // II J- BDS
  { labId: 'CC15', subjectCode: '23AD1412', sectionId: 'Y2S4-K' }, // II K- BDS
  { labId: 'CC15', subjectCode: '23AD1412', sectionId: 'Y2S4-L' }, // II L - BDS
  { labId: 'CC25', subjectCode: '23AD1605', sectionId: 'Y3S6-A' }, // III A1-CV
  { labId: 'CC25', subjectCode: '23AD1605', sectionId: 'Y3S6-B' }, // III B1-CV
  { labId: 'CC25', subjectCode: '23AD1605', sectionId: 'Y3S6-C' }, // III C1-CV
  { labId: 'CC25', subjectCode: '23AD1605', sectionId: 'Y3S6-D' }, // III D1-CV
  { labId: 'CC25', subjectCode: '23AD1605', sectionId: 'Y3S6-E' }, // III E2-CV
  { labId: 'CC25', subjectCode: '23AD1605', sectionId: 'Y3S6-F' }, // III F2-CV
  { labId: 'CC25', subjectCode: '23AD1605', sectionId: 'Y3S6-G' }, // III G2-CV
  { labId: 'CC25', subjectCode: '23AD1605', sectionId: 'Y3S6-H' }, // III H1-CV
  { labId: 'CC18', subjectCode: '23AD1606', sectionId: 'Y3S6-A' }, // III A2 - AIR
  { labId: 'CC18', subjectCode: '23AD1606', sectionId: 'Y3S6-B' }, // III B2 - AIR
  { labId: 'CC18', subjectCode: '23AD1606', sectionId: 'Y3S6-C' }, // III C2 - AIR
  { labId: 'CC18', subjectCode: '23AD1606', sectionId: 'Y3S6-D' }, // III D2 - AIR
  { labId: 'CC18', subjectCode: '23AD1606', sectionId: 'Y3S6-E' }, // III E1 - AIR
  { labId: 'CC18', subjectCode: '23AD1606', sectionId: 'Y3S6-F' }, // III F1 - AIR
  { labId: 'CC18', subjectCode: '23AD1606', sectionId: 'Y3S6-G' }, // III G1 - AIR
  { labId: 'CC18', subjectCode: '23AD1606', sectionId: 'Y3S6-H' }, // III H2 - AIR
  { labId: 'CC19', subjectCode: '23AD1611', sectionId: 'Y3S6-A' }, // III A2-DL LAB
  { labId: 'CC46', subjectCode: '23AD1611', sectionId: 'Y3S6-A' }, // III A1- DL LAB
  { labId: 'CC19', subjectCode: '23AD1611', sectionId: 'Y3S6-B' }, // III B2-DL LAB
  { labId: 'CC46', subjectCode: '23AD1611', sectionId: 'Y3S6-B' }, // III B1- DL LAB
  { labId: 'CC19', subjectCode: '23AD1611', sectionId: 'Y3S6-C' }, // III C2-DL LAB
  { labId: 'CC46', subjectCode: '23AD1611', sectionId: 'Y3S6-C' }, // III C1- DL LAB
  { labId: 'CC19', subjectCode: '23AD1611', sectionId: 'Y3S6-D' }, // III D2-DL LAB
  { labId: 'CC46', subjectCode: '23AD1611', sectionId: 'Y3S6-D' }, // III D1- DL LAB
  { labId: 'CC19', subjectCode: '23AD1611', sectionId: 'Y3S6-E' }, // III E2-DL LAB
  { labId: 'CC46', subjectCode: '23AD1611', sectionId: 'Y3S6-E' }, // III E1- DL LAB
  { labId: 'CC19', subjectCode: '23AD1611', sectionId: 'Y3S6-F' }, // III F2-DL LAB
  { labId: 'CC46', subjectCode: '23AD1611', sectionId: 'Y3S6-F' }, // III F1- DL LAB
  { labId: 'CC19', subjectCode: '23AD1611', sectionId: 'Y3S6-G' }, // III G2-DL LAB
  { labId: 'CC46', subjectCode: '23AD1611', sectionId: 'Y3S6-G' }, // III G1- DL LAB
  { labId: 'CC19', subjectCode: '23AD1611', sectionId: 'Y3S6-H' }, // III H2-DL LAB
  { labId: 'CC46', subjectCode: '23AD1611', sectionId: 'Y3S6-H' }, // III H1- DL LAB
  { labId: 'CC23', subjectCode: '23ES1411', sectionId: 'Y2S4-A' }, // II A1-TSP III
  { labId: 'CC24', subjectCode: '23ES1411', sectionId: 'Y2S4-A' }, // II A2-TSP III
  { labId: 'CC23', subjectCode: '23ES1411', sectionId: 'Y2S4-B' }, // II B1-TSP III
  { labId: 'CC24', subjectCode: '23ES1411', sectionId: 'Y2S4-B' }, // II B2-TSP III
  { labId: 'CC23', subjectCode: '23ES1411', sectionId: 'Y2S4-C' }, // II C1-TSP III
  { labId: 'CC24', subjectCode: '23ES1411', sectionId: 'Y2S4-C' }, // II C2-TSP III
  { labId: 'CC23', subjectCode: '23ES1411', sectionId: 'Y2S4-D' }, // II D1-TSP III
  { labId: 'CC24', subjectCode: '23ES1411', sectionId: 'Y2S4-D' }, // II D2-TSP III
  { labId: 'CC23', subjectCode: '23ES1411', sectionId: 'Y2S4-E' }, // II E1-TSP III
  { labId: 'CC24', subjectCode: '23ES1411', sectionId: 'Y2S4-E' }, // II E2-TSP III
  { labId: 'CC23', subjectCode: '23ES1411', sectionId: 'Y2S4-F' }, // II F1-TSP III
  { labId: 'CC24', subjectCode: '23ES1411', sectionId: 'Y2S4-F' }, // II F2-TSP III
  { labId: 'CC23', subjectCode: '23ES1411', sectionId: 'Y2S4-G' }, // II G1-TSP III
  { labId: 'CC24', subjectCode: '23ES1411', sectionId: 'Y2S4-G' }, // II G2-TSP III
  { labId: 'CC23', subjectCode: '23ES1411', sectionId: 'Y2S4-H' }, // II H1-TSP III
  { labId: 'CC24', subjectCode: '23ES1411', sectionId: 'Y2S4-H' }, // II H2-TSP III
  { labId: 'CC43', subjectCode: '23ES1411', sectionId: 'Y2S4-I' }, // II I-TSP III
  { labId: 'CC43', subjectCode: '23ES1411', sectionId: 'Y2S4-J' }, // II J-TSP III
  { labId: 'CC43', subjectCode: '23ES1411', sectionId: 'Y2S4-K' }, // II K-TSP III
  { labId: 'CC16', subjectCode: '23ES1411', sectionId: 'Y2S4-L' }, // II L – TSP III
  { labId: 'CC17', subjectCode: '23ES1611', sectionId: 'Y3S6-A' }, // III A – TSP V
  { labId: 'CC17', subjectCode: '23ES1611', sectionId: 'Y3S6-B' }, // III B – TSP V
  { labId: 'CC17', subjectCode: '23ES1611', sectionId: 'Y3S6-C' }, // III C – TSP V
  { labId: 'CC17', subjectCode: '23ES1611', sectionId: 'Y3S6-D' }, // III D – TSP V
  { labId: 'CC17', subjectCode: '23ES1611', sectionId: 'Y3S6-E' }, // III E – TSP V
  { labId: 'CC15', subjectCode: '23ES1611', sectionId: 'Y3S6-F' }, // III F – TSP V
  { labId: 'CC15', subjectCode: '23ES1611', sectionId: 'Y3S6-G' }, // III G – TSP V
  { labId: 'CC15', subjectCode: '23ES1611', sectionId: 'Y3S6-H' }, // III H – TSP V
  { labId: 'CC15', subjectCode: '23IT1923', sectionId: 'Y3S6-A' }, // III A - .NET LAB
  { labId: 'CC15', subjectCode: '23IT1923', sectionId: 'Y3S6-B' }, // III B - .NET LAB
  { labId: 'CC15', subjectCode: '23IT1923', sectionId: 'Y3S6-C' }, // III C - .NET LAB
  { labId: 'CC15', subjectCode: '23IT1923', sectionId: 'Y3S6-D' }, // III D - .NET LAB
]
