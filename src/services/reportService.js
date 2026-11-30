const ExcelJS = require('exceljs');
const PDFDocument = require('pdfkit');

// Helper: Calcular edad a partir de fecha de nacimiento YYYY-MM-DD
function calcularEdad(fechaNac) {
  if (!fechaNac) return '';
  const hoy = new Date();
  const nac = new Date(fechaNac);
  if (isNaN(nac.getTime())) return '';
  let edad = hoy.getFullYear() - nac.getFullYear();
  const mes = hoy.getMonth() - nac.getMonth();
  if (mes < 0 || (mes === 0 && hoy.getDate() < nac.getDate())) {
    edad--;
  }
  return edad >= 0 ? edad : '';
}

// Normalizar condición a categorías estadísticas mayores
function categorizarCondicion(condicion) {
  const c = (condicion || '').toLowerCase();
  if (c.includes('autis') || c.includes('tea')) return 'AUTISMO';
  if (c.includes('cognit') || c.includes('intelectual') || c.includes('retardo') || c.includes('deficit cogn')) return 'DISCAPACIDAD INTELECTUAL';
  if (c.includes('motor') || c.includes('fina') || c.includes('fisic') || c.includes('físic')) return 'DISCAPACIDAD FISICO MOTORA';
  return 'DIFICULTADES PARA EL APRENDIZAJE';
}

// Clasificar nivel educativo a partir del nombre del plantel o grado
function categorizarNivel(nombreInstitucion, grado) {
  const inst = (nombreInstitucion || '').toLowerCase();
  const grd = (grado || '').toLowerCase();
  if (inst.includes('comunitario')) return 'COMUNITARIO';
  if (grd.includes('inicial') || grd.includes('preescolar')) return 'EDUCACIÓN INICIAL';
  if (inst.includes('liceo') || grd.includes('año')) return 'EDUCACIÓN MEDIA GENERAL';
  return 'EDUCACIÓN PRIMARIA';
}

/**
 * Obtener datos consolidados agrupados por institución con soporte de filtros
 * filters: { scope, docente_id, estudiante_id }
 */
function getReportData(db, filters = {}) {
  const instituciones = db.prepare('SELECT * FROM instituciones WHERE activo = 1 ORDER BY id ASC').all();

  let query = `
    SELECT 
      e.id,
      e.institucion_id,
      e.docente_id,
      e.numero_orden,
      e.nombres_apellidos,
      e.cedula_identidad,
      e.fecha_nacimiento,
      e.sexo,
      e.grado_seccion,
      i.nombre_institucion,
      u.nombre_completo AS docente_nombre,
      m.condicion,
      m.estatus_diagnostico,
      m.observaciones,
      m.atencion_psicologica,
      m.entrevista_social,
      m.informe_integral,
      m.toma_medicamento,
      m.medicamento_detalles,
      r.nombre_representante,
      r.cedula_representante,
      r.parentesco,
      r.telefono
    FROM estudiantes e
    LEFT JOIN instituciones i ON e.institucion_id = i.id
    LEFT JOIN usuarios u ON e.docente_id = u.id
    LEFT JOIN expedientes_medicos m ON e.id = m.estudiante_id
    LEFT JOIN representantes r ON e.id = r.estudiante_id
    WHERE e.activo = 1
  `;

  const params = [];

  if (filters.estudiante_id) {
    query += ` AND e.id = ?`;
    params.push(filters.estudiante_id);
  } else if (filters.docente_id) {
    if (filters.docente_id === 'sin_asignar') {
      query += ` AND (e.docente_id IS NULL OR e.docente_id = 0)`;
    } else {
      query += ` AND e.docente_id = ?`;
      params.push(Number(filters.docente_id));
    }
  }

  query += ` ORDER BY e.institucion_id ASC, e.numero_orden ASC, e.id ASC`;

  const estudiantesRaw = db.prepare(query).all(...params);

  // Determinar texto descriptivo del filtro
  let filtroDesc = 'Reporte General (Todos los planteles)';
  if (filters.estudiante_id && estudiantesRaw.length > 0) {
    filtroDesc = `Expediente Individual: ${estudiantesRaw[0].nombres_apellidos}`;
  } else if (filters.docente_id) {
    if (filters.docente_id === 'sin_asignar') {
      filtroDesc = 'Expedientes Sin Docente Asignado';
    } else {
      const docObj = db.prepare('SELECT nombre_completo FROM usuarios WHERE id = ?').get(filters.docente_id);
      filtroDesc = docObj ? `Docente Asignado: ${docObj.nombre_completo}` : `Docente ID: ${filters.docente_id}`;
    }
  }

  // Agrupar estrictamente omitiendo instituciones que no tengan estudiantes
  const dataPorInstitucion = instituciones.map(inst => {
    const estudiantes = estudiantesRaw.filter(e => e.institucion_id === inst.id);
    return {
      institucion: inst,
      estudiantes: estudiantes.map((e, idx) => ({
        ...e,
        numero: e.numero_orden || (idx + 1),
        edad: calcularEdad(e.fecha_nacimiento),
        sexoCorto: (e.sexo === 'Femenino' || e.sexo === 'F') ? 'F' : 'M',
        checkPsico: (e.atencion_psicologica === 'Sí' || e.atencion_psicologica === 'X') ? 'X' : (e.atencion_psicologica || '—'),
        checkSocial: (e.entrevista_social === 'Realizada' || e.entrevista_social === 'Sí') ? 'X' : (e.entrevista_social || '—'),
        checkInforme: (e.informe_integral === 'Listo' || e.informe_integral === 'Sí') ? 'X' : ((e.informe_integral === 'En proceso') ? 'EN PROCESO' : (e.informe_integral || '—')),
        medicamentoCorto: e.toma_medicamento === 'Sí' ? 'SÍ' : 'NO'
      }))
    };
  }).filter(group => group.estudiantes.length > 0);

  return { instituciones, estudiantesRaw, dataPorInstitucion, filtroDesc };
}

/**
 * Generar Excel (.xlsx) institucional oficial con formato limpio y tipografías claras
 */
async function generateExcelReport(db, filters = {}) {
  const { dataPorInstitucion, estudiantesRaw, filtroDesc } = getReportData(db, filters);

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SREI - Servicio Especial de Educación Inclusiva';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Matrícula e Inclusión SREI', {
    pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1 },
    views: [{ showGridLines: true }]
  });

  // Configuración de anchos de columna
  sheet.columns = [
    { key: 'col1', width: 6 },   // N°
    { key: 'col2', width: 14 },  // CÉDULA
    { key: 'col3', width: 34 },  // NOMBRES Y APELLIDOS
    { key: 'col4', width: 14 },  // FECHA DE NAC
    { key: 'col5', width: 8 },   // EDAD
    { key: 'col6', width: 8 },   // SEXO
    { key: 'col7', width: 15 },  // GRADO / SECC
    { key: 'col8', width: 28 },  // CONDICIÓN DIAGNÓSTICA
    { key: 'col9', width: 26 },  // DOCENTE RESPONSABLE
    { key: 'col10', width: 26 }, // REPRESENTANTE
    { key: 'col11', width: 16 }, // TELÉFONO
    { key: 'col12', width: 10 }, // PSI
    { key: 'col13', width: 10 }, // SOC
    { key: 'col14', width: 14 }, // INFORME
    { key: 'col15', width: 12 }, // MEDICAMENTO
    { key: 'col16', width: 34 }  // OBSERVACIONES
  ];

  // Membrete Institucional Superior
  const titleRow1 = sheet.addRow(['', 'REPÚBLICA BOLIVARIANA DE VENEZUELA · MINISTERIO DEL PODER POPULAR PARA LA EDUCACIÓN']);
  titleRow1.getCell(2).font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF64748B' } };

  const titleRow2 = sheet.addRow(['', 'SISTEMA DE REGISTRO ESTUDIANTIL INCLUSIVO (SREI)']);
  titleRow2.getCell(2).font = { name: 'Calibri', size: 14, bold: true, color: { argb: 'FF1E3A8A' } };

  const titleRow3 = sheet.addRow(['', `REPORTE OFICIAL DE EXPEDIENTES · ${filtroDesc.toUpperCase()}`]);
  titleRow3.getCell(2).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FF0D9488' } };

  const hoyStr = new Date().toLocaleDateString('es-VE', { year: 'numeric', month: 'long', day: 'numeric' });
  const metaRow = sheet.addRow(['', `Dirección: Magister Amparo Aguilar  |  Fecha de emisión: ${hoyStr}  |  Total Expedientes: ${estudiantesRaw.length}`]);
  metaRow.getCell(2).font = { name: 'Calibri', size: 9, italic: true, color: { argb: 'FF475569' } };

  sheet.addRow([]); // Espaciado

  // Si no hay estudiantes registrados bajo este criterio
  if (dataPorInstitucion.length === 0) {
    const emptyRow = sheet.addRow(['', 'No se encontraron expedientes registrados con los criterios de filtro seleccionados.']);
    emptyRow.getCell(2).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFDC2626' } };
    sheet.addRow([]);
    return await workbook.xlsx.writeBuffer();
  }

  // Recorrer cada institución que SÍ posea estudiantes
  for (const group of dataPorInstitucion) {
    // Encabezado de Institución
    const nombreInstRow = sheet.addRow([
      '',
      `PLANTEL: ${group.institucion.nombre_institucion.toUpperCase()}  (Estudiantes: ${group.estudiantes.length})`
    ]);
    nombreInstRow.getCell(2).font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } };
    nombreInstRow.getCell(2).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E3A8A' }
    };
    nombreInstRow.height = 24;

    // Encabezados de Columnas de la Tabla
    const headerRow = sheet.addRow([
      'N°',
      'CÉDULA',
      'NOMBRES Y APELLIDOS',
      'FECHA NAC',
      'EDAD',
      'SEXO',
      'GRADO',
      'CONDICIÓN DIAGNÓSTICA',
      'DOCENTE RESPONSABLE',
      'REPRESENTANTE',
      'TELÉFONO',
      'PSI',
      'SOC',
      'INFORME',
      'MED.',
      'OBSERVACIONES'
    ]);
    headerRow.height = 22;

    headerRow.eachCell((cell) => {
      cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF0F172A' }
      };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
        bottom: { style: 'medium', color: { argb: 'FF1E3A8A' } },
        right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
      };
    });

    // Filas de Datos de Estudiantes
    group.estudiantes.forEach((est, rIdx) => {
      const dataRow = sheet.addRow([
        est.numero,
        est.cedula_identidad || '—',
        est.nombres_apellidos,
        est.fecha_nacimiento || '—',
        est.edad,
        est.sexoCorto,
        est.grado_seccion,
        est.condicion,
        est.docente_nombre || 'Sin asignar',
        est.nombre_representante || '—',
        est.telefono || '—',
        est.checkPsico,
        est.checkSocial,
        est.checkInforme,
        est.medicamentoCorto,
        est.observaciones || ''
      ]);
      dataRow.height = 20;

      const bgHex = (rIdx % 2 === 0) ? 'FFFFFFFF' : 'FFF8FAFC';

      dataRow.eachCell((cell, colNum) => {
        cell.font = { name: 'Calibri', size: 9, color: { argb: 'FF1E293B' } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: bgHex }
        };
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };

        // Resaltar en negrita el nombre y la condición
        if (colNum === 3 || colNum === 8) {
          cell.font = { name: 'Calibri', size: 9, bold: true, color: { argb: 'FF0F172A' } };
        }

        // Alineación específica
        if ([1, 2, 4, 5, 6, 7, 11, 12, 13, 14, 15].includes(colNum)) {
          cell.alignment = { horizontal: 'center', vertical: 'middle' };
        } else {
          cell.alignment = { horizontal: 'left', vertical: 'middle' };
        }
      });
    });

    // Resumen por Grado y Sexo del Plantel
    const conteoGrados = {};
    let totalVaronesInst = 0;
    let totalHembrasInst = 0;

    group.estudiantes.forEach(est => {
      const g = (est.grado_seccion || 'SIN ASIGNAR').trim();
      if (!conteoGrados[g]) {
        conteoGrados[g] = { varones: 0, hembras: 0 };
      }
      if (est.sexoCorto === 'M') {
        conteoGrados[g].varones++;
        totalVaronesInst++;
      } else {
        conteoGrados[g].hembras++;
        totalHembrasInst++;
      }
    });

    sheet.addRow([]); // Espaciado

    // Tabla Resumen del Plantel
    const subHeader = sheet.addRow(['', '', '', '', '', '', '', 'GRADO / SECCIÓN', 'VARONES', 'HEMBRAS', 'TOTAL']);
    [8, 9, 10, 11].forEach(c => {
      subHeader.getCell(c).font = { bold: true, size: 9, color: { argb: 'FFFFFFFF' } };
      subHeader.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF475569' } };
      subHeader.getCell(c).alignment = { horizontal: 'center', vertical: 'middle' };
    });

    Object.keys(conteoGrados).forEach(grd => {
      const c = conteoGrados[grd];
      const r = sheet.addRow(['', '', '', '', '', '', '', grd, c.varones, c.hembras, c.varones + c.hembras]);
      [8, 9, 10, 11].forEach(col => {
        r.getCell(col).font = { size: 9 };
        r.getCell(col).alignment = { horizontal: 'center', vertical: 'middle' };
        r.getCell(col).border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } }
        };
      });
    });

    // Fila Total del Plantel
    const totalRow = sheet.addRow(['', '', '', '', '', '', '', 'TOTAL MATRÍCULA', totalVaronesInst, totalHembrasInst, totalVaronesInst + totalHembrasInst]);
    [8, 9, 10, 11].forEach(c => {
      totalRow.getCell(c).font = { bold: true, size: 9, color: { argb: 'FF1E3A8A' } };
      totalRow.getCell(c).alignment = { horizontal: 'center', vertical: 'middle' };
      totalRow.getCell(c).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    });

    sheet.addRow([]); // Separador de sección
  }

  // Si es un reporte general o de múltiples alumnos, incluir consolidado demográfico final
  if (estudiantesRaw.length > 1) {
    sheet.addRow([]);
    const consHeader = sheet.addRow(['', 'CONSOLIDADO ESTADÍSTICO GENERAL · SERVICIO ESPECIAL DE EDUCACIÓN INCLUSIVA']);
    consHeader.getCell(2).font = { bold: true, size: 11, color: { argb: 'FF1E3A8A' } };

    const categorias = [
      'DIFICULTADES PARA EL APRENDIZAJE',
      'AUTISMO',
      'DISCAPACIDAD INTELECTUAL',
      'DISCAPACIDAD FISICO MOTORA'
    ];

    const conteoCategorias = {
      'DIFICULTADES PARA EL APRENDIZAJE': { V: 0, H: 0 },
      'AUTISMO': { V: 0, H: 0 },
      'DISCAPACIDAD INTELECTUAL': { V: 0, H: 0 },
      'DISCAPACIDAD FISICO MOTORA': { V: 0, H: 0 }
    };

    estudiantesRaw.forEach(e => {
      const cat = categorizarCondicion(e.condicion);
      const s = (e.sexo === 'Femenino' || e.sexo === 'F') ? 'H' : 'V';
      if (conteoCategorias[cat]) {
        conteoCategorias[cat][s]++;
      }
    });

    const catHead = sheet.addRow(['', 'CONDICIÓN DIAGNÓSTICA AGRUPADA', 'VARONES', 'HEMBRAS', 'TOTAL']);
    [2, 3, 4, 5].forEach(col => {
      catHead.getCell(col).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      catHead.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D9488' } };
      catHead.getCell(col).alignment = { horizontal: 'center' };
    });

    let totalVGeneral = 0;
    let totalHGeneral = 0;

    categorias.forEach(cat => {
      const v = conteoCategorias[cat].V;
      const h = conteoCategorias[cat].H;
      totalVGeneral += v;
      totalHGeneral += h;
      const r = sheet.addRow(['', cat, v, h, v + h]);
      [2, 3, 4, 5].forEach(col => {
        r.getCell(col).font = { size: 9 };
        r.getCell(col).alignment = col === 2 ? { horizontal: 'left' } : { horizontal: 'center' };
      });
    });

    const totalCatRow = sheet.addRow(['', 'TOTAL GENERAL POR CONDICIÓN', totalVGeneral, totalHGeneral, totalVGeneral + totalHGeneral]);
    [2, 3, 4, 5].forEach(col => {
      totalCatRow.getCell(col).font = { bold: true, size: 9, color: { argb: 'FF1E3A8A' } };
      totalCatRow.getCell(col).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
      totalCatRow.getCell(col).alignment = col === 2 ? { horizontal: 'left' } : { horizontal: 'center' };
    });
  }

  return await workbook.xlsx.writeBuffer();
}

/**
 * Generar Reporte Consolidado PDF en Formato Apaisado (Landscape Legal)
 * Con maquetación robusta, membrete y paginación
 */
function generatePdfReport(db, filters = {}) {
  return new Promise((resolve, reject) => {
    try {
      const { dataPorInstitucion, estudiantesRaw, filtroDesc } = getReportData(db, filters);

      const doc = new PDFDocument({
        layout: 'landscape',
        size: 'LEGAL',
        margin: 25,
        bufferPages: true
      });

      const chunks = [];
      doc.on('data', chunk => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', err => reject(err));

      const pageWidth = 1008;
      const contentWidth = 958; // 1008 - 25*2
      const hoyStr = new Date().toLocaleDateString('es-VE', { year: 'numeric', month: 'long', day: 'numeric' });

      // Columnas del PDF Consolidado (Total ancho: 958)
      const cols = [
        { name: 'N°', w: 22, x: 25, align: 'center' },
        { name: 'CÉDULA', w: 55, x: 47, align: 'left' },
        { name: 'NOMBRES Y APELLIDOS', w: 135, x: 102, align: 'left' },
        { name: 'FECHA NAC', w: 50, x: 237, align: 'center' },
        { name: 'EDAD', w: 25, x: 287, align: 'center' },
        { name: 'SEXO', w: 24, x: 312, align: 'center' },
        { name: 'GRADO', w: 50, x: 336, align: 'left' },
        { name: 'CONDICIÓN DIAGNÓSTICA', w: 120, x: 386, align: 'left' },
        { name: 'DOCENTE RESPONSABLE', w: 90, x: 506, align: 'left' },
        { name: 'REPRESENTANTE', w: 95, x: 596, align: 'left' },
        { name: 'TELÉFONO', w: 58, x: 691, align: 'left' },
        { name: 'PSI', w: 24, x: 749, align: 'center' },
        { name: 'SOC', w: 24, x: 773, align: 'center' },
        { name: 'INF', w: 24, x: 797, align: 'center' },
        { name: 'MED', w: 26, x: 821, align: 'center' },
        { name: 'OBSERVACIONES', w: 111, x: 847, align: 'left' }
      ];

      // Función para imprimir cabecera de la tabla
      const renderTableHeaders = (yPos) => {
        doc.rect(25, yPos, contentWidth, 14).fill('#0F172A');
        cols.forEach(c => {
          doc.fontSize(6.5).font('Helvetica-Bold').fillColor('#FFFFFF')
             .text(c.name, c.x + 2, yPos + 3.5, { width: c.w - 4, align: c.align });
        });
      };

      // Función para imprimir membrete superior
      const renderHeader = () => {
        doc.fontSize(8).font('Helvetica').fillColor('#64748B')
           .text('REPÚBLICA BOLIVARIANA DE VENEZUELA · MINISTERIO DEL PODER POPULAR PARA LA EDUCACIÓN', 25, 20, { align: 'center', width: contentWidth });
        doc.fontSize(13).font('Helvetica-Bold').fillColor('#1E3A8A')
           .text('SISTEMA DE REGISTRO ESTUDIANTIL INCLUSIVO (SREI)', 25, 32, { align: 'center', width: contentWidth });
        doc.fontSize(9).font('Helvetica-Bold').fillColor('#0D9488')
           .text(`REPORTE OFICIAL DE EXPEDIENTES · ${filtroDesc.toUpperCase()}`, 25, 48, { align: 'center', width: contentWidth });
        doc.fontSize(7.5).font('Helvetica').fillColor('#475569')
           .text(`Dirección: Magister Amparo Aguilar  |  Fecha de emisión: ${hoyStr}  |  Expedientes listados: ${estudiantesRaw.length}`, 25, 62, { align: 'center', width: contentWidth });
        
        // Línea decorativa
        doc.moveTo(25, 74).lineTo(983, 74).strokeColor('#CBD5E1').lineWidth(0.8).stroke();
        doc.y = 82;
      };

      renderHeader();

      // Caso: Cero estudiantes registrados
      if (dataPorInstitucion.length === 0) {
        doc.rect(25, 120, contentWidth, 50).fillAndStroke('#F8FAFC', '#E2E8F0');
        doc.fontSize(10).font('Helvetica-Bold').fillColor('#DC2626')
           .text('No se encontraron expedientes registrados con los criterios seleccionados.', 25, 138, { align: 'center', width: contentWidth });
      } else {
        // Recorrer cada institución que tenga estudiantes
        dataPorInstitucion.forEach((group, gIdx) => {
          // Si el espacio restante es insuficiente para el título y la tabla, saltar de página
          if (doc.y > 480) {
            doc.addPage();
            renderHeader();
          }

          // Banner de la Institución
          const bannerY = doc.y;
          doc.rect(25, bannerY, contentWidth, 18).fill('#1E3A8A');
          doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#FFFFFF')
             .text(`PLANTEL: ${group.institucion.nombre_institucion.toUpperCase()}  (${group.estudiantes.length} ESTUDIANTE${group.estudiantes.length > 1 ? 'S' : ''})`, 35, bannerY + 4.5);

          doc.y = bannerY + 20;

          // Cabecera de columnas
          const headY = doc.y;
          renderTableHeaders(headY);
          doc.y = headY + 16;

          // Filas de estudiantes
          group.estudiantes.forEach((est, rowIdx) => {
            if (doc.y > 545) {
              doc.addPage();
              renderHeader();
              // Re-imprimir cabecera de la tabla en la nueva página
              const newHeadY = doc.y;
              renderTableHeaders(newHeadY);
              doc.y = newHeadY + 16;
            }

            const rowY = doc.y;
            const bg = (rowIdx % 2 === 0) ? '#FFFFFF' : '#F8FAFC';
            doc.rect(25, rowY, contentWidth, 13).fill(bg);

            // Borde inferior sutil
            doc.moveTo(25, rowY + 13).lineTo(983, rowY + 13).strokeColor('#E2E8F0').lineWidth(0.5).stroke();

            // Dibujar cada celda con tipografía clara y ellipsis para evitar desbordes
            doc.fontSize(6.5).font('Helvetica').fillColor('#1E293B');

            // 1. N°
            doc.text(String(est.numero), cols[0].x, rowY + 3, { width: cols[0].w, align: cols[0].align });
            // 2. Cédula
            doc.text(est.cedula_identidad || '—', cols[1].x, rowY + 3, { width: cols[1].w, align: cols[1].align, ellipsis: true });
            // 3. Nombres (Bold)
            doc.font('Helvetica-Bold').fillColor('#0F172A').text(est.nombres_apellidos, cols[2].x, rowY + 3, { width: cols[2].w, align: cols[2].align, ellipsis: true });
            // 4. Fecha Nac
            doc.font('Helvetica').fillColor('#1E293B').text(est.fecha_nacimiento || '—', cols[3].x, rowY + 3, { width: cols[3].w, align: cols[3].align });
            // 5. Edad
            doc.text(String(est.edad || '—'), cols[4].x, rowY + 3, { width: cols[4].w, align: cols[4].align });
            // 6. Sexo
            doc.text(est.sexoCorto, cols[5].x, rowY + 3, { width: cols[5].w, align: cols[5].align });
            // 7. Grado
            doc.text(est.grado_seccion, cols[6].x, rowY + 3, { width: cols[6].w, align: cols[6].align, ellipsis: true });
            // 8. Condición (Bold)
            doc.font('Helvetica-Bold').fillColor('#0F172A').text(est.condicion, cols[7].x, rowY + 3, { width: cols[7].w, align: cols[7].align, ellipsis: true });
            // 9. Docente Responsable
            doc.font('Helvetica').fillColor('#334155').text(est.docente_nombre || 'Sin asignar', cols[8].x, rowY + 3, { width: cols[8].w, align: cols[8].align, ellipsis: true });
            // 10. Representante
            doc.text(est.nombre_representante || '—', cols[9].x, rowY + 3, { width: cols[9].w, align: cols[9].align, ellipsis: true });
            // 11. Teléfono
            doc.text(est.telefono || '—', cols[10].x, rowY + 3, { width: cols[10].w, align: cols[10].align, ellipsis: true });
            // 12. Psi
            doc.text(est.checkPsico, cols[11].x, rowY + 3, { width: cols[11].w, align: cols[11].align });
            // 13. Soc
            doc.text(est.checkSocial, cols[12].x, rowY + 3, { width: cols[12].w, align: cols[12].align });
            // 14. Inf
            doc.text(est.checkInforme, cols[13].x, rowY + 3, { width: cols[13].w, align: cols[13].align });
            // 15. Med
            doc.text(est.medicamentoCorto, cols[14].x, rowY + 3, { width: cols[14].w, align: cols[14].align });
            // 16. Observaciones
            doc.text(est.observaciones || '—', cols[15].x, rowY + 3, { width: cols[15].w, align: cols[15].align, ellipsis: true });

            doc.y = rowY + 14;
          });

          doc.moveDown(0.8);
        });
      }

      // Numeración de páginas en el pie
      const range = doc.bufferedPageRange();
      for (let i = range.start; i < range.start + range.count; i++) {
        doc.switchToPage(i);
        doc.moveTo(25, 578).lineTo(983, 578).strokeColor('#E2E8F0').lineWidth(0.5).stroke();
        doc.fontSize(7).font('Helvetica').fillColor('#94A3B8')
           .text(`SREI · Servicio Especial de Educación Inclusiva  |  Documento Oficial Confidencial  |  Página ${i + 1} de ${range.count}`, 25, 584, { align: 'center', width: contentWidth });
      }

      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

/**
 * Generar Ficha Individual de Expediente en PDF (Formato Vertical Carta / Letter)
 * Reproducción exacta del formulario de los 4 bloques con membrete y líneas de firma
 */
function generateFichaEstudiantePdf(db, estudianteId) {
  return new Promise((resolve, reject) => {
    try {
      const query = `
        SELECT 
          e.id,
          e.institucion_id,
          e.docente_id,
          e.numero_orden,
          e.nombres_apellidos,
          e.cedula_identidad,
          e.fecha_nacimiento,
          e.sexo,
          e.grado_seccion,
          i.nombre_institucion,
          u.nombre_completo AS docente_nombre,
          u.email AS docente_email,
          m.condicion,
          m.estatus_diagnostico,
          m.observaciones,
          m.atencion_psicologica,
          m.entrevista_social,
          m.informe_integral,
          m.toma_medicamento,
          m.medicamento_detalles,
          r.nombre_representante,
          r.cedula_representante,
          r.parentesco,
          r.telefono
        FROM estudiantes e
        LEFT JOIN instituciones i ON e.institucion_id = i.id
        LEFT JOIN usuarios u ON e.docente_id = u.id
        LEFT JOIN expedientes_medicos m ON e.id = m.estudiante_id
        LEFT JOIN representantes r ON e.id = r.estudiante_id
        WHERE e.id = ? AND e.activo = 1
      `;

      const est = db.prepare(query).get(estudianteId);
      if (!est) {
        throw new Error('El expediente del estudiante no fue encontrado o está inactivo.');
      }

      const doc = new PDFDocument({
        layout: 'portrait',
        size: 'LETTER',
        margin: 36,
        bufferPages: true
      });

      const chunks = [];
      doc.on('data', chunk => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', err => reject(err));

      const pageWidth = 612;
      const contentWidth = 540; // 612 - 36*2
      const edad = calcularEdad(est.fecha_nacimiento);
      const hoyStr = new Date().toLocaleDateString('es-VE', { year: 'numeric', month: 'long', day: 'numeric' });
      const expCode = `EXP-${String(est.id).padStart(5, '0')}`;

      // ==========================================
      // MEMBRETE OFICIAL
      // ==========================================
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#475569')
         .text('REPÚBLICA BOLIVARIANA DE VENEZUELA', 36, 32, { align: 'center', width: contentWidth });
      doc.text('MINISTERIO DEL PODER POPULAR PARA LA EDUCACIÓN', 36, 42, { align: 'center', width: contentWidth });
      doc.fontSize(11).font('Helvetica-Bold').fillColor('#1E3A8A')
         .text('SERVICIO ESPECIAL DE EDUCACIÓN INCLUSIVA (SREI)', 36, 54, { align: 'center', width: contentWidth });
      doc.fontSize(9).font('Helvetica-Bold').fillColor('#0D9488')
         .text('EXPEDIENTE ESCOLAR Y PEDAGÓGICO INDIVIDUAL', 36, 68, { align: 'center', width: contentWidth });

      // Tarjeta de Código y Fecha
      doc.rect(36, 82, contentWidth, 20).fillAndStroke('#F1F5F9', '#CBD5E1');
      doc.fontSize(8).font('Helvetica-Bold').fillColor('#1E3A8A')
         .text(`CÓDIGO: ${expCode}`, 46, 87);
      doc.fontSize(8).font('Helvetica').fillColor('#475569')
         .text(`FECHA DE EMISIÓN: ${hoyStr}   |   DIRECCIÓN: MAG. AMPARO AGUILAR`, 210, 87, { align: 'right', width: 356 });

      doc.y = 110;

      // ==========================================
      // BLOQUE 1: IDENTIFICACIÓN INSTITUCIONAL
      // ==========================================
      const b1Y = doc.y;
      doc.rect(36, b1Y, contentWidth, 18).fill('#1E3A8A');
      doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#FFFFFF')
         .text('1. IDENTIFICACIÓN INSTITUCIONAL Y DEL ESTUDIANTE', 46, b1Y + 5);

      const b1BoxY = b1Y + 18;
      const b1Height = 84;
      doc.rect(36, b1BoxY, contentWidth, b1Height).fillAndStroke('#F8FAFC', '#CBD5E1');

      // Grid de datos Bloque 1
      const renderItem = (label, val, x, y, w) => {
        doc.fontSize(7.5).font('Helvetica').fillColor('#64748B').text(label, x, y, { width: w });
        doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#0F172A').text(val || '—', x, y + 10, { width: w, ellipsis: true });
      };

      renderItem('Plantel Educativo:', est.nombre_institucion, 46, b1BoxY + 8, 300);
      renderItem('N° de Orden:', est.numero_orden ? String(est.numero_orden) : '—', 360, b1BoxY + 8, 80);
      renderItem('Cédula de Identidad:', est.cedula_identidad || 'Sin Cédula', 450, b1BoxY + 8, 115);

      renderItem('Nombres y Apellidos del Estudiante:', est.nombres_apellidos, 46, b1BoxY + 34, 300);
      renderItem('Fecha Nacimiento:', est.fecha_nacimiento, 360, b1BoxY + 34, 90);
      renderItem('Edad / Sexo:', `${edad ? edad + ' años' : '—'} (${est.sexo || '—'})`, 460, b1BoxY + 34, 105);

      renderItem('Grado y Sección:', est.grado_seccion, 46, b1BoxY + 58, 200);
      renderItem('Docente Especialista Responsable:', est.docente_nombre ? `${est.docente_nombre} (${est.docente_email || 'Activo'})` : 'Sin docente asignado actualmente', 256, b1BoxY + 58, 310);

      doc.y = b1BoxY + b1Height + 12;

      // ==========================================
      // BLOQUE 2: CONDICIÓN DIAGNÓSTICA
      // ==========================================
      const b2Y = doc.y;
      doc.rect(36, b2Y, contentWidth, 18).fill('#065F46');
      doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#FFFFFF')
         .text('2. CONDICIÓN DIAGNÓSTICA Y VALORACIÓN PEDAGÓGICA', 46, b2Y + 5);

      const b2BoxY = b2Y + 18;
      const b2Height = 88;
      doc.rect(36, b2BoxY, contentWidth, b2Height).fillAndStroke('#F0FDF4', '#A7F3D0');

      renderItem('Condición Principal:', est.condicion, 46, b2BoxY + 8, 320);
      renderItem('Estatus Diagnóstico:', est.estatus_diagnostico || 'Evaluado', 380, b2BoxY + 8, 185);

      // Recuadro interior de observaciones
      doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#065F46')
         .text('Observaciones y Seguimiento Pedagógico:', 46, b2BoxY + 32);
      
      doc.rect(46, b2BoxY + 44, contentWidth - 20, 36).fillAndStroke('#FFFFFF', '#CBD5E1');
      doc.fontSize(7.5).font('Helvetica').fillColor('#334155')
         .text(est.observaciones || 'Sin observaciones adicionales registradas en el expediente escolar.', 52, b2BoxY + 48, { width: contentWidth - 32, height: 28, ellipsis: true });

      doc.y = b2BoxY + b2Height + 12;

      // ==========================================
      // BLOQUE 3: REPRESENTANTE LEGAL
      // ==========================================
      const b3Y = doc.y;
      doc.rect(36, b3Y, contentWidth, 18).fill('#334155');
      doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#FFFFFF')
         .text('3. REPRESENTANTE LEGAL Y CONTACTO FAMILIAR', 46, b3Y + 5);

      const b3BoxY = b3Y + 18;
      const b3Height = 44;
      doc.rect(36, b3BoxY, contentWidth, b3Height).fillAndStroke('#F8FAFC', '#CBD5E1');

      renderItem('Nombre del Representante:', est.nombre_representante, 46, b3BoxY + 8, 200);
      renderItem('Cédula:', est.cedula_representante || '—', 256, b3BoxY + 8, 90);
      renderItem('Parentesco:', est.parentesco || 'Representante Legal', 356, b3BoxY + 8, 90);
      renderItem('Teléfono Contacto:', est.telefono, 456, b3BoxY + 8, 110);

      doc.y = b3BoxY + b3Height + 12;

      // ==========================================
      // BLOQUE 4: CHECKLIST DIGITAL Y MEDICACIÓN
      // ==========================================
      const b4Y = doc.y;
      doc.rect(36, b4Y, contentWidth, 18).fill('#1E3A8A');
      doc.fontSize(8.5).font('Helvetica-Bold').fillColor('#FFFFFF')
         .text('4. ESTATUS DE DOCUMENTACIÓN (CHECKLIST DIGITAL) Y MEDICACIÓN', 46, b4Y + 5);

      const b4BoxY = b4Y + 18;
      const b4Height = 75;
      doc.rect(36, b4BoxY, contentWidth, b4Height).fillAndStroke('#F8FAFC', '#CBD5E1');

      // 3 Indicadores de Checklist
      const checkItem = (title, status, x, y, w) => {
        doc.rect(x, y, w, 22).fillAndStroke('#FFFFFF', '#E2E8F0');
        doc.fontSize(7).font('Helvetica').fillColor('#64748B').text(title, x + 5, y + 4, { width: w - 10 });
        const isOk = (status === 'Sí' || status === 'Realizada' || status === 'Listo');
        const color = isOk ? '#059669' : '#D97706';
        doc.fontSize(8).font('Helvetica-Bold').fillColor(color).text(status || 'Pendiente', x + 5, y + 12, { width: w - 10 });
      };

      checkItem('Atención Psicológica:', est.atencion_psicologica || 'No', 46, b4BoxY + 8, 160);
      checkItem('Entrevista Social:', est.entrevista_social || 'Pendiente', 216, b4BoxY + 8, 160);
      checkItem('Informe Integral:', est.informe_integral || 'Pendiente', 386, b4BoxY + 8, 180);

      // Sub-bloque Medicamentos
      doc.y = b4BoxY + 36;
      const tomaMed = est.toma_medicamento === 'Sí';
      if (tomaMed) {
        doc.rect(46, b4BoxY + 36, contentWidth - 20, 32).fillAndStroke('#FFFBEB', '#FDE68A');
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#92400E')
           .text('MEDICACIÓN ACTIVA: SÍ', 54, b4BoxY + 41);
        doc.fontSize(7.5).font('Helvetica').fillColor('#78350F')
           .text(`Especificaciones / Tratamiento: ${est.medicamento_detalles || 'Sin posología añadida.'}`, 54, b4BoxY + 52, { width: contentWidth - 36, ellipsis: true });
      } else {
        doc.rect(46, b4BoxY + 36, contentWidth - 20, 32).fillAndStroke('#FFFFFF', '#E2E8F0');
        doc.fontSize(7.5).font('Helvetica-Bold').fillColor('#059669')
           .text('MEDICACIÓN: NO REQUIERE', 54, b4BoxY + 41);
        doc.fontSize(7.5).font('Helvetica').fillColor('#64748B')
           .text('El estudiante no tiene indicada administración de medicamentos durante la jornada escolar.', 54, b4BoxY + 52);
      }

      doc.y = b4BoxY + b4Height + 35;

      // ==========================================
      // VALIDACIÓN Y FIRMAS OFICIALES
      // ==========================================
      const signY = doc.y;
      
      // Firma Docente
      doc.moveTo(60, signY).lineTo(250, signY).strokeColor('#334155').lineWidth(0.8).stroke();
      doc.fontSize(8).font('Helvetica-Bold').fillColor('#0F172A')
         .text('DOCENTE ESPECIALISTA RESPONSABLE', 60, signY + 6, { width: 190, align: 'center' });
      doc.fontSize(7.5).font('Helvetica').fillColor('#475569')
         .text(est.docente_nombre || 'Docente de Aula / Especialista', 60, signY + 16, { width: 190, align: 'center' });
      doc.text('Firma y Cédula de Identidad', 60, signY + 26, { width: 190, align: 'center' });

      // Firma Dirección
      doc.moveTo(350, signY).lineTo(540, signY).strokeColor('#334155').lineWidth(0.8).stroke();
      doc.fontSize(8).font('Helvetica-Bold').fillColor('#0F172A')
         .text('DIRECCIÓN DEL PLANTEL / SELLO OFICIAL', 350, signY + 6, { width: 190, align: 'center' });
      doc.fontSize(7.5).font('Helvetica').fillColor('#475569')
         .text('Magister Amparo Aguilar', 350, signY + 16, { width: 190, align: 'center' });
      doc.text('Dirección SREI', 350, signY + 26, { width: 190, align: 'center' });

      // ==========================================
      // PIE DE PÁGINA
      // ==========================================
      doc.moveTo(36, 745).lineTo(576, 745).strokeColor('#E2E8F0').lineWidth(0.6).stroke();
      doc.fontSize(6.5).font('Helvetica').fillColor('#94A3B8')
         .text('Documento Oficial de Confidencialidad Pedagógica · Sistema de Registro Estudiantil Inclusivo (SREI) · Todos los derechos reservados', 36, 752, { align: 'center', width: contentWidth });

      doc.end();
    } catch (error) {
      reject(error);
    }
  });
}

module.exports = {
  getReportData,
  generateExcelReport,
  generatePdfReport,
  generateFichaEstudiantePdf
};
