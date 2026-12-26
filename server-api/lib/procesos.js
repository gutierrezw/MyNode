// Estado de los procesos programados que corren en esta PC, para la tool MCP get_procesos (BACKLOG 123).
// Solo lectura: no escribe en la BD ni toca los archivos. gmail-purge y monitor-drive no están acá:
// dejan su fila en una planilla de Drive y el tablero la lee con el conector de Google Drive.
const fs = require("fs");
const path = require("path");
const ReportManager = require("./ReportManager");

const BACKUP_DUMPS = "G:/Mi unidad/Backup/dumps";
const BACKUP_LOG = "C:/Users/InversionesWildaga/Documents/backup_diario.log";
const BACKUP_DUMPS_MAX = 5; // monitor-drive (Apps Script) deja los 5 últimos: más es que la rotación no borra
const HORAS_MAX_BACKUP = 26; // corre todos los días a las 07:00
const DIAS_MAX_REPORTE = 8; // corre los lunes a las 08:00

function horasDesde(fecha) {
    return fecha ? (Date.now() - new Date(fecha).getTime()) / 3600000 : null;
}

async function estadoReporteMysql(pool) {
    // tabla_grande entra en cada corrida, así que el MAX es la fecha de la última corrida
    const [[{ ultima }]] = await pool.query(
        "SELECT MAX(fecha_ejecucion) AS ultima FROM reportes_historial WHERE tipo_reporte = 'schema_health'"
    );
    const abiertos = (await ReportManager.ultimo(pool, "schema_health")).map((r) => {
        const { query_sample_text, ...detalle } = r.reporte || {}; // query_sample_text trae literales: no sale
        return {
            id: r.id,
            categoria: r.categoria,
            referencia: r.referencia,
            estado: r.estado,
            fecha: r.fecha_ejecucion,
            no_reproducido: r.no_reproducido,
            detalle,
        };
    });
    const alertas = [];
    const horas = horasDesde(ultima);
    if (horas === null || horas > DIAS_MAX_REPORTE * 24) {
        alertas.push(ultima ? `No corre hace ${Math.floor(horas / 24)} días` : "No corrió nunca");
    }
    for (const r of abiertos) {
        if (r.categoria !== "tabla_grande" && r.estado === "detectado" && !r.no_reproducido) {
            alertas.push(`${r.categoria}: ${r.referencia}`);
        }
    }
    return { ultima_corrida: ultima, abiertos, alertas };
}

function estadoBackup() {
    const alertas = [];
    let dumps = null;
    try {
        dumps = fs
            .readdirSync(BACKUP_DUMPS)
            .filter((f) => f.endsWith(".sql"))
            .map((f) => {
                const st = fs.statSync(path.join(BACKUP_DUMPS, f));
                return { archivo: f, mb: Math.round(st.size / 1048576), fecha: st.mtime };
            })
            .sort((a, b) => b.archivo.localeCompare(a.archivo));
    } catch (e) {
        alertas.push(`No se puede leer la carpeta de dumps de Drive (${e.code || e.message})`);
    }

    let log = null;
    try {
        const texto = fs.readFileSync(BACKUP_LOG, "latin1");
        const valor = (re) => {
            const m = texto.match(re);
            return m ? m[1].trim() : null;
        };
        log = {
            fecha: fs.statSync(BACKUP_LOG).mtime,
            inicio: valor(/INICIO BACKUP:(.*)/),
            fin: valor(/FIN BACKUP:(.*)/),
            estado: valor(/ESTADO:(.*)/),
            errores: texto
                .split(/\r?\n/)
                .filter((l) => /^\s*ERROR - /.test(l))
                .map((l) => l.trim()),
        };
    } catch (e) {
        alertas.push(`No se puede leer el log del backup (${e.code || e.message})`);
    }

    if (log) {
        const horasLog = horasDesde(log.fecha);
        if (horasLog > HORAS_MAX_BACKUP) alertas.push(`No corre hace ${Math.floor(horasLog)} h`);
        if (log.estado !== "OK") alertas.push(`Estado del último backup: ${log.estado || "sin terminar"}`);
        alertas.push(...log.errores);
    }
    if (dumps && dumps.length === 0) alertas.push("No hay dumps en Drive");
    if (dumps && dumps.length) {
        const horasDump = horasDesde(dumps[0].fecha);
        if (horasDump > HORAS_MAX_BACKUP) alertas.push(`El dump más nuevo tiene ${Math.floor(horasDump)} h`);
    }
    if (dumps && dumps.length > BACKUP_DUMPS_MAX) {
        alertas.push(`${dumps.length} dumps en Drive: la rotación no está borrando`);
    }
    return { dumps, dumps_max: BACKUP_DUMPS_MAX, log, alertas };
}

async function getProcesos(pool) {
    return {
        generado: new Date().toISOString(),
        reporte_mysql: await estadoReporteMysql(pool),
        backup: estadoBackup(),
    };
}

module.exports = { getProcesos };
