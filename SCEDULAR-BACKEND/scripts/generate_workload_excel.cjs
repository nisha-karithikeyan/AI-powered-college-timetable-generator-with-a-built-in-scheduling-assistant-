const fs = require('fs');
const path = require('path');
const ExcelJS = require('exceljs');

const dbPath = path.join(__dirname, '../data/scedular_local_db.json');
const db = JSON.parse(fs.readFileSync(dbPath, 'utf8'));

function findFaculty(name) {
  if (!name) return null;
  const cleanName = name.replace(/^(Dr|Mr|Mrs|Ms)[\.\s]+/i, '').trim().toLowerCase();
  for (const f of db.faculty) {
    const fClean = f.name.replace(/^(Dr|Mr|Mrs|Ms)[\.\s]+/i, '').trim().toLowerCase();
    if (fClean === cleanName) return f;
    const tokensA = cleanName.split(/[\s\.\-_]+/).filter(t => t.length > 2);
    const tokensB = fClean.split(/[\s\.\-_]+/).filter(t => t.length > 2);
    if (tokensA.length > 0 && tokensB.length > 0) {
      if (tokensA.some(ta => tokensB.includes(ta))) return f;
    }
  }
  return null;
}

async function buildWorkloadExcel() {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SCEDULAR';
  wb.lastModifiedBy = 'SCEDULAR';
  wb.created = new Date();
  wb.modified = new Date();

  const ws = wb.addWorksheet('Workload', {
    views: [{ showGridLines: true }]
  });

  ws.columns = [
    { header: 'Semester', key: 'semester', width: 12 },
    { header: 'Subject Code / Name', key: 'subject', width: 28 },
    { header: 'Section', key: 'section', width: 12 },
    { header: 'Teacher / Faculty', key: 'faculty', width: 32 },
    { header: 'Component', key: 'component', width: 14 },
    { header: 'Batch', key: 'batch', width: 10 }
  ];

  // Header styling
  const headerRow = ws.getRow(1);
  headerRow.height = 28;
  headerRow.eachCell(cell => {
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF312E81' } // Rich Indigo
    };
    cell.font = {
      name: 'Calibri',
      size: 11,
      bold: true,
      color: { argb: 'FFFFFFFF' }
    };
    cell.alignment = { vertical: 'middle', horizontal: 'center' };
    cell.border = {
      top: { style: 'thin', color: { argb: 'FF4338CA' } },
      bottom: { style: 'medium', color: { argb: 'FF1E1B4B' } },
      left: { style: 'thin', color: { argb: 'FF4338CA' } },
      right: { style: 'thin', color: { argb: 'FF4338CA' } }
    };
  });

  const rows = [];

  // ==========================================
  // SEMESTER IV (Sections A - L)
  // ==========================================
  const sem4Sections = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L'];
  
  // Teachers from verified department schedule (IV sem.docx)
  const sem4Allocations = {
    // Machine Learning: PAIRED
    '23AD1401': {
      A: { teacher: 'MRS.BALA ABIRAMI', comp: 'THEORY' },
      B: { teacher: 'MRS.BABISHA A', comp: 'THEORY' },
      C: { teacher: 'MRS.BALA ABIRAMI', comp: 'THEORY' },
      D: { teacher: 'MRS.BABISHA A', comp: 'THEORY' },
      E: { teacher: 'Mrs.GOMATHI', comp: 'THEORY' },
      F: { teacher: 'Mrs.GOMATHI', comp: 'THEORY' },
      G: { teacher: 'Mr.Venkatesan', comp: 'THEORY' },
      H: { teacher: 'Mr.Venkatesan', comp: 'THEORY' },
      I: { teacher: 'Mr.M.VETRISELVAN', comp: 'THEORY' },
      J: { teacher: 'Mr.M.VETRISELVAN', comp: 'THEORY' },
      K: { teacher: 'MR.DEEPAK KUMAR', comp: 'THEORY' },
      L: { teacher: 'MR.DEEPAK KUMAR', comp: 'THEORY' }
    },
    '23AD1411': {
      A: { teacher: 'MRS.BALA ABIRAMI', comp: 'LAB' },
      B: { teacher: 'MRS.BABISHA A', comp: 'LAB' },
      C: { teacher: 'MRS.BALA ABIRAMI', comp: 'LAB' },
      D: { teacher: 'MRS.BABISHA A', comp: 'LAB' },
      E: { teacher: 'Mrs.GOMATHI', comp: 'LAB' },
      F: { teacher: 'Mrs.GOMATHI', comp: 'LAB' },
      G: { teacher: 'Mr.Venkatesan', comp: 'LAB' },
      H: { teacher: 'Mr.Venkatesan', comp: 'LAB' },
      I: { teacher: 'Mr.M.VETRISELVAN', comp: 'LAB' },
      J: { teacher: 'Mr.M.VETRISELVAN', comp: 'LAB' },
      K: { teacher: 'MR.DEEPAK KUMAR', comp: 'LAB' },
      L: { teacher: 'MR.DEEPAK KUMAR', comp: 'LAB' }
    },
    // Basics of Data Science
    '23AD1402': {
      A: { teacher: 'MRS.S.PADMA PRIYA', comp: 'THEORY' },
      B: { teacher: 'MRS.S.PADMA PRIYA', comp: 'THEORY' },
      C: { teacher: 'MS.R.VAISHNAVI', comp: 'THEORY' },
      D: { teacher: 'MRS.J.SUGANYA DEVI', comp: 'THEORY' },
      E: { teacher: 'MS.R.VAISHNAVI', comp: 'THEORY' },
      F: { teacher: 'MR.P.KALIAPPAN', comp: 'THEORY' },
      G: { teacher: 'MR.P.KALIAPPAN', comp: 'THEORY' },
      H: { teacher: 'MRS.V.REKHA', comp: 'THEORY' },
      I: { teacher: 'DR. T. SELVA BANU PRIYA', comp: 'THEORY' },
      J: { teacher: 'MRS.V.REKHA', comp: 'THEORY' },
      K: { teacher: 'DR. T. SELVA BANU PRIYA', comp: 'THEORY' },
      L: { teacher: 'Mrs.S.VIMALA', comp: 'THEORY' }
    },
    '23AD1412': {
      A: { teacher: 'MRS.S.PADMA PRIYA', comp: 'LAB' },
      B: { teacher: 'MRS.S.PADMA PRIYA', comp: 'LAB' },
      C: { teacher: 'MS.R.VAISHNAVI', comp: 'LAB' },
      D: { teacher: 'MRS.J.SUGANYA DEVI', comp: 'LAB' },
      E: { teacher: 'MS.R.VAISHNAVI', comp: 'LAB' },
      F: { teacher: 'MR.P.KALIAPPAN', comp: 'LAB' },
      G: { teacher: 'MR.P.KALIAPPAN', comp: 'LAB' },
      H: { teacher: 'MR.P.KALIAPPAN', comp: 'LAB' },
      I: { teacher: 'DR. T. SELVA BANU PRIYA', comp: 'LAB' },
      J: { teacher: 'MRS.V.REKHA', comp: 'LAB' },
      K: { teacher: 'DR. T. SELVA BANU PRIYA', comp: 'LAB' },
      L: { teacher: 'Mrs.S.VIMALA', comp: 'LAB' }
    },
    // Software Development and Practices
    '23AD1403': {
      A: { teacher: 'DR.T.KALAICHELVI', comp: 'THEORY' },
      B: { teacher: 'MRS.J.SUGANYA DEVI', comp: 'THEORY' },
      C: { teacher: 'DR.T.KALAICHELVI', comp: 'THEORY' },
      D: { teacher: 'DR.T.KALAICHELVI', comp: 'THEORY' },
      E: { teacher: 'MS.SHYAMALA P', comp: 'THEORY' },
      F: { teacher: 'Dr.V.MAHA VAISHNAVI', comp: 'THEORY' },
      G: { teacher: 'Dr.N.R.RAM MOHAN', comp: 'THEORY' },
      H: { teacher: 'MS.SHYAMALA P', comp: 'THEORY' },
      I: { teacher: 'MS.SHYAMALA P', comp: 'THEORY' },
      J: { teacher: 'Dr.N.R.RAM MOHAN', comp: 'THEORY' },
      K: { teacher: 'Dr.V.MAHA VAISHNAVI', comp: 'THEORY' },
      L: { teacher: 'Dr.N.R.RAM MOHAN', comp: 'THEORY' }
    },
    // System Software and Operating Systems
    '23AD1404': {
      A: { teacher: 'DR.S.RAVEENA', comp: 'BOTH' },
      B: { teacher: 'MR.R.SELVAM', comp: 'BOTH' },
      C: { teacher: 'MR.R.SELVAM', comp: 'BOTH' },
      D: { teacher: 'DR.S.RAVEENA', comp: 'THEORY' },
      E: { teacher: 'MRS.S.SWATHI', comp: 'THEORY' },
      F: { teacher: 'Mrs.GLORY SANGEETHA.R', comp: 'BOTH' },
      G: { teacher: 'Mrs.GLORY SANGEETHA.R', comp: 'THEORY' },
      H: { teacher: 'MRS.P.RANJIDHA', comp: 'BOTH' },
      I: { teacher: 'MRS.S.SWATHI', comp: 'BOTH' },
      J: { teacher: 'MRS.P.RANJIDHA', comp: 'BOTH' },
      K: { teacher: 'MR.S.SURESH', comp: 'BOTH' },
      L: { teacher: 'MR.S.SURESH', comp: 'BOTH' }
    },
    // Split SSOS Labs for D, E, G
    '23AD1404-LAB': {
      D: { teacher: 'MRS.P.RANJIDHA', comp: 'LAB' },
      E: { teacher: 'MR.R.SELVAM', comp: 'LAB' },
      G: { teacher: 'MR.S.SURESH', comp: 'LAB' }
    },
    // Tele Health Technology
    '21EC1011': {
      A: { teacher: 'Dr.M.VIDHYA SREE', comp: 'THEORY' },
      B: { teacher: 'MRS.K.SARANYA', comp: 'THEORY' },
      C: { teacher: 'Dr.M.VIDHYA SREE', comp: 'THEORY' },
      D: { teacher: 'Dr.M.VIDHYA SREE', comp: 'THEORY' },
      E: { teacher: 'Mr.A.SANKARAN', comp: 'THEORY' },
      F: { teacher: 'Mr.A.SANKARAN', comp: 'THEORY' },
      G: { teacher: 'DR. A. VIJAYA MAHENDRA VARMAN', comp: 'THEORY' },
      H: { teacher: 'Mr.A.SANKARAN', comp: 'THEORY' },
      I: { teacher: 'MRS.K.SARANYA', comp: 'THEORY' },
      J: { teacher: 'DR. A. VIJAYA MAHENDRA VARMAN', comp: 'THEORY' },
      K: { teacher: 'MRS.K.SARANYA', comp: 'THEORY' },
      L: { teacher: 'DR. A. VIJAYA MAHENDRA VARMAN', comp: 'THEORY' }
    },
    // Technical Skill Practices III
    '23ES1411': {
      A: { teacher: 'MRS.S.PADMA PRIYA', comp: 'LAB' },
      B: { teacher: 'MRS.K.SARANYA', comp: 'LAB' },
      C: { teacher: 'DR.T.KALAICHELVI', comp: 'LAB' },
      D: { teacher: 'MRS.BABISHA A', comp: 'LAB' },
      E: { teacher: 'MRS.J.SUGANYA DEVI', comp: 'LAB' },
      F: { teacher: 'Mrs.GOMATHI', comp: 'LAB' },
      G: { teacher: 'DR. A. VIJAYA MAHENDRA VARMAN', comp: 'LAB' },
      H: { teacher: 'Mr.Venkatesan', comp: 'LAB' },
      I: { teacher: 'MS.SHYAMALA P', comp: 'LAB' },
      J: { teacher: 'DR. A. VIJAYA MAHENDRA VARMAN', comp: 'LAB' },
      K: { teacher: 'DR. T. SELVA BANU PRIYA', comp: 'LAB' },
      L: { teacher: 'MRS.J.SUGANYA DEVI', comp: 'LAB' }
    },
    // Skills for Career Building and Development II
    '23HS1401': {
      A: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      B: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      C: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      D: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      E: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      F: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      G: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      H: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      I: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      J: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      K: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      L: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' }
    },
    // Quantitative Aptitude Practices IV
    '23HS1402': {
      A: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      B: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      C: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      D: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      E: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      F: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      G: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      H: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      I: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      J: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      K: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' },
      L: { teacher: 'Dr.E.JANAKI', comp: 'THEORY' }
    },
    // Library
    'LIBRARY-IV': {
      A: { teacher: 'Dr.M.VIDHYA SREE', comp: 'THEORY' },
      B: { teacher: 'DR.T.KALAICHELVI', comp: 'THEORY' },
      C: { teacher: 'Dr.M.VIDHYA SREE', comp: 'THEORY' },
      D: { teacher: 'Dr.M.VIDHYA SREE', comp: 'THEORY' },
      E: { teacher: 'Mr.A.SANKARAN', comp: 'THEORY' },
      F: { teacher: 'Mr.A.SANKARAN', comp: 'THEORY' },
      G: { teacher: 'DR. A. VIJAYA MAHENDRA VARMAN', comp: 'THEORY' },
      H: { teacher: 'Mr.A.SANKARAN', comp: 'THEORY' },
      I: { teacher: 'MRS.K.SARANYA', comp: 'THEORY' },
      J: { teacher: 'DR.S.RAVEENA', comp: 'THEORY' },
      K: { teacher: 'MS.SHYAMALA P', comp: 'THEORY' },
      L: { teacher: 'Dr.N.R.RAM MOHAN', comp: 'THEORY' }
    }
  };

  // Push Sem IV
  for (const [subCode, secMap] of Object.entries(sem4Allocations)) {
    const code = subCode === '23AD1404-LAB' ? '23AD1404' : subCode;
    for (const [sec, alloc] of Object.entries(secMap)) {
      const fac = findFaculty(alloc.teacher);
      rows.push({
        semester: 'IV',
        subject: code,
        section: sec,
        faculty: fac ? fac.name : alloc.teacher,
        component: alloc.comp,
        batch: ''
      });
    }
  }

  // ==========================================
  // SEMESTER VI (Sections A - H)
  // ==========================================
  const sem6Sections = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
  const sem6Allocations = {
    // Deep Learning
    '23AD1601': {
      A: { teacher: 'Dr.C.GNANA PRAKASAM', comp: 'THEORY' },
      B: { teacher: 'DR.V.RATHINAPRIYA', comp: 'THEORY' },
      C: { teacher: 'MRS.MEGALA', comp: 'THEORY' },
      D: { teacher: 'MRS.MEGALA', comp: 'THEORY' },
      E: { teacher: 'Dr.K.JAYASHREE', comp: 'THEORY' },
      F: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      G: { teacher: 'DR.V.RATHINAPRIYA', comp: 'THEORY' },
      H: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' }
    },
    '23AD1611': {
      A: { teacher: 'Dr.C.GNANA PRAKASAM', comp: 'LAB' },
      B: { teacher: 'DR.V.RATHINAPRIYA', comp: 'LAB' },
      C: { teacher: 'MRS.MEGALA', comp: 'LAB' },
      D: { teacher: 'Dr.K.JAYASHREE', comp: 'LAB' },
      E: { teacher: 'Dr.K.JAYASHREE', comp: 'LAB' },
      F: { teacher: 'Dr.C.GNANA PRAKASAM', comp: 'LAB' },
      G: { teacher: 'DR.V.RATHINAPRIYA', comp: 'LAB' },
      H: { teacher: 'MRS.MEGALA', comp: 'LAB' }
    },
    // Business Analytics
    '23AD1603': {
      A: { teacher: 'Dr.T.VEERAMANI', comp: 'THEORY' },
      B: { teacher: 'Dr.A.JOSHI', comp: 'THEORY' },
      C: { teacher: 'MR. M. SADHASIVAM', comp: 'THEORY' },
      D: { teacher: 'MR. M. SADHASIVAM', comp: 'THEORY' },
      E: { teacher: 'Dr.A.JOSHI', comp: 'THEORY' },
      F: { teacher: 'Dr.T.VEERAMANI', comp: 'THEORY' },
      G: { teacher: 'Dr.S.CHAKARAVARTHI', comp: 'THEORY' },
      H: { teacher: 'Dr.S.CHAKARAVARTHI', comp: 'THEORY' }
    },
    // Computer Vision
    '23AD1605': {
      A: { teacher: 'Mrs.S.MAHA LAKSHMI', comp: 'BOTH' },
      B: { teacher: 'Mrs.R.VASANTHI', comp: 'BOTH' },
      C: { teacher: 'Mrs.R.VASANTHI', comp: 'BOTH' },
      D: { teacher: 'Mrs.S.MAHA LAKSHMI', comp: 'BOTH' },
      E: { teacher: 'MRS.P.SATHYABAMA', comp: 'BOTH' },
      F: { teacher: 'MRS.P.SATHYABAMA', comp: 'BOTH' },
      G: { teacher: 'DR.D.S. SHAJI', comp: 'BOTH' },
      H: { teacher: 'DR.D.S. SHAJI', comp: 'THEORY' }
    },
    '23AD1605-LAB': {
      H: { teacher: 'MRS.P.SATHYABAMA', comp: 'LAB' }
    },
    // AI in Robotics
    '23AD1606': {
      A: { teacher: 'Mrs.R.PRIYA', comp: 'BOTH' },
      B: { teacher: 'Mrs.R.PRIYA', comp: 'THEORY' },
      C: { teacher: 'Mrs.R.VIDHYA MUTHULAKSHMI', comp: 'BOTH' },
      D: { teacher: 'MRS.J.ANITHA', comp: 'BOTH' },
      E: { teacher: 'MRS.J.ANITHA', comp: 'BOTH' },
      F: { teacher: 'Dr. C. BHARANI DHARAN', comp: 'BOTH' },
      G: { teacher: 'Mrs.R.VIDHYA MUTHULAKSHMI', comp: 'BOTH' },
      H: { teacher: 'Dr. C. BHARANI DHARAN', comp: 'BOTH' }
    },
    '23AD1606-LAB': {
      B: { teacher: 'Mrs.R.VIDHYA MUTHULAKSHMI', comp: 'LAB' }
    },
    // Technical Skill Practices V
    '23ES1611': {
      A: { teacher: 'Dr.T.VEERAMANI', comp: 'LAB' },
      B: { teacher: 'Mrs.S.MAHA LAKSHMI', comp: 'LAB' },
      C: { teacher: 'Dr.C.VIVEK', comp: 'LAB' },
      D: { teacher: 'Dr.N.SIVAKUMAR', comp: 'LAB' },
      E: { teacher: 'DR.S.RAVEENA', comp: 'LAB' },
      F: { teacher: 'Dr.M.S MAHARAJAN', comp: 'LAB' },
      G: { teacher: 'Dr.C.VIVEK', comp: 'LAB' },
      H: { teacher: 'Dr.S.CHAKARAVARTHI', comp: 'LAB' }
    },
    // Systems Engineering
    '23ME1006': {
      A: { teacher: 'Dr.N.SIVAKUMAR', comp: 'THEORY' },
      B: { teacher: 'Dr.C.VIVEK', comp: 'THEORY' },
      C: { teacher: 'Dr.C.VIVEK', comp: 'THEORY' },
      D: { teacher: 'Dr.N.SIVAKUMAR', comp: 'THEORY' }
    },
    // .NET Full Stack
    '23IT1923': {
      A: { teacher: 'DR.S.SRINIDHI', comp: 'THEORY' },
      B: { teacher: 'DR.S.SRINIDHI', comp: 'THEORY' },
      C: { teacher: 'DR.E.BHUVANESWARI', comp: 'THEORY' },
      D: { teacher: 'DR.E.BHUVANESWARI', comp: 'THEORY' }
    },
    // Quantum Computing
    '23CS1908': {
      E: { teacher: 'Mrs.GLORY SANGEETHA.R', comp: 'THEORY' },
      F: { teacher: 'Dr.M.S MAHARAJAN', comp: 'THEORY' },
      G: { teacher: 'Dr.M.S MAHARAJAN', comp: 'THEORY' },
      H: { teacher: 'Dr.M.S MAHARAJAN', comp: 'THEORY' }
    },
    // Library
    'LIBRARY-VI': {
      A: { teacher: 'MRS.P.RANJIDHA', comp: 'THEORY' },
      B: { teacher: 'MRS.J.SUGANYA DEVI', comp: 'THEORY' },
      C: { teacher: 'MRS.P.RANJIDHA', comp: 'THEORY' },
      D: { teacher: 'Dr.N.SIVAKUMAR', comp: 'THEORY' },
      E: { teacher: 'MR.R.SELVAM', comp: 'THEORY' },
      F: { teacher: 'Dr.M.S MAHARAJAN', comp: 'THEORY' },
      G: { teacher: 'MRS.P.RANJIDHA', comp: 'THEORY' },
      H: { teacher: 'DR.S.RAVEENA', comp: 'THEORY' }
    }
  };

  // Push Sem VI
  for (const [subCode, secMap] of Object.entries(sem6Allocations)) {
    const code = subCode.endsWith('-LAB') ? subCode.replace('-LAB', '') : subCode;
    for (const [sec, alloc] of Object.entries(secMap)) {
      const fac = findFaculty(alloc.teacher);
      rows.push({
        semester: 'VI',
        subject: code,
        section: sec,
        faculty: fac ? fac.name : alloc.teacher,
        component: alloc.comp,
        batch: ''
      });
    }
  }

  // ==========================================
  // SEMESTER VIII (Sections A - H)
  // ==========================================
  const sem8Allocations = {
    '23IT1906': { // Software Testing and Automation
      E: { teacher: 'MRS.V.REKHA', comp: 'THEORY' },
      F: { teacher: 'Dr.S.CHAKARAVARTHI', comp: 'THEORY' },
      G: { teacher: 'Dr.S.MALATHI', comp: 'THEORY' },
      H: { teacher: 'MR. M. SADHASIVAM', comp: 'THEORY' }
    },
    '23AD1908': { // Big Data Management
      E: { teacher: 'Mrs.S.VIMALA', comp: 'THEORY' },
      F: { teacher: 'DR.D.S. SHAJI', comp: 'THEORY' },
      G: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      H: { teacher: 'Dr.T.VEERAMANI', comp: 'THEORY' }
    },
    '23AD1907': { // Ethics in AI
      A: { teacher: 'MRS.S.SWATHI', comp: 'THEORY' },
      B: { teacher: 'Dr.N.SIVAKUMAR', comp: 'THEORY' },
      C: { teacher: 'Dr.V.MAHA VAISHNAVI', comp: 'THEORY' },
      D: { teacher: 'Dr.C.VIVEK', comp: 'THEORY' }
    },
    '23IT1905': { // DevOps
      A: { teacher: 'DR.S.SRINIDHI', comp: 'THEORY' },
      B: { teacher: 'DR.E.BHUVANESWARI', comp: 'THEORY' },
      C: { teacher: 'Dr.K.JAYASHREE', comp: 'THEORY' },
      D: { teacher: 'Dr.C.GNANA PRAKASAM', comp: 'THEORY' }
    },
    '23AD1811': { // Project Work
      A: { teacher: 'Dr.S.MALATHI', comp: 'THEORY' },
      B: { teacher: 'DR.E.BHUVANESWARI', comp: 'THEORY' },
      C: { teacher: 'Dr.K.JAYASHREE', comp: 'THEORY' },
      D: { teacher: 'DR.V.RATHINAPRIYA', comp: 'THEORY' },
      E: { teacher: 'Mrs.S.VIMALA', comp: 'THEORY' },
      F: { teacher: 'Dr.S.CHAKARAVARTHI', comp: 'THEORY' },
      G: { teacher: 'Dr.W.GRACY THERESA', comp: 'THEORY' },
      H: { teacher: 'MR. M. SADHASIVAM', comp: 'THEORY' }
    }
  };

  // Push Sem VIII
  for (const [code, secMap] of Object.entries(sem8Allocations)) {
    for (const [sec, alloc] of Object.entries(secMap)) {
      const fac = findFaculty(alloc.teacher);
      rows.push({
        semester: 'VIII',
        subject: code,
        section: sec,
        faculty: fac ? fac.name : alloc.teacher,
        component: alloc.comp,
        batch: ''
      });
    }
  }

  // Add all rows to worksheet with styling
  rows.forEach((r, idx) => {
    const row = ws.addRow(r);
    row.height = 20;
    const isEven = idx % 2 === 0;
    row.eachCell((cell, colNum) => {
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: isEven ? 'FFFFFFFF' : 'FFF8FAFC' } // White / Slate-50
      };
      cell.font = {
        name: 'Calibri',
        size: 10,
        color: { argb: 'FF1E293B' }
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: colNum === 1 || colNum === 3 || colNum === 5 || colNum === 6 ? 'center' : 'left'
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
      };
    });
  });

  const outPath = path.resolve('Panimalar_AI_DS_Workload_Even_2026_2027.xlsx');
  await wb.xlsx.writeFile(outPath);
  console.log('Workload workbook created successfully at:', outPath);
  console.log('Total rows added:', rows.length);
}

buildWorkloadExcel().catch(err => {
  console.error('Error:', err);
  process.exit(1);
});
