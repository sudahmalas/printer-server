"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const electron_1 = require("electron");
const path = __importStar(require("path"));
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const pdf_to_printer_1 = require("pdf-to-printer");
const sqlite3_1 = __importDefault(require("sqlite3"));
const fs_1 = __importDefault(require("fs"));
const isDev = !electron_1.app.isPackaged && process.env.NODE_ENV !== 'production';
// Auto-start dari Registry/login item mengirim --hidden: mulai tanpa jendela.
const launchHidden = !isDev && process.argv.includes('--hidden');
// --- Memory Optimizations ---
// Menonaktifkan proses GPU untuk menghemat RAM hingga 40-50 MB
electron_1.app.disableHardwareAcceleration();
// Membatasi ukuran heap memori V8 Node.js maksimal 64MB (default bisa ratusan MB)
electron_1.app.commandLine.appendSwitch('js-flags', '--max-old-space-size=64');
let mainWindow = null;
let tray = null;
let db;
let currentPrintEngine = 'native';
// --- Database Setup ---
const dbPath = path.join(electron_1.app.getPath('userData'), 'printer_mappings.sqlite');
db = new sqlite3_1.default.Database(dbPath, (err) => {
    if (err)
        console.error('Database connection error:', err);
    else {
        db.run(`CREATE TABLE IF NOT EXISTS mappings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      printer_name TEXT NOT NULL
    )`);
        db.run(`CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`, () => {
            db.get(`SELECT value FROM settings WHERE key = 'print_engine'`, (err, row) => {
                if (row && (row.value === 'native' || row.value === 'sumatra')) {
                    currentPrintEngine = row.value;
                    console.log(`[Database] Loaded print_engine: ${currentPrintEngine}`);
                }
            });
        });
    }
});
// --- Express Server Setup ---
const server = (0, express_1.default)();
server.use((0, cors_1.default)());
server.use(express_1.default.json());
// API: Get physical printers
server.get('/printers', async (req, res) => {
    try {
        const printers = await (0, pdf_to_printer_1.getPrinters)();
        res.json({ success: true, data: printers });
    }
    catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
});
const os_1 = __importDefault(require("os"));
// API: Get mappings
server.get('/mappings', (req, res) => {
    db.all('SELECT * FROM mappings', (err, rows) => {
        if (err)
            res.status(500).json({ success: false });
        else
            res.json({ success: true, data: rows });
    });
});
// API: Get Network IPs
server.get('/network-ips', (req, res) => {
    const nets = os_1.default.networkInterfaces();
    const results = [];
    for (const name of Object.keys(nets)) {
        for (const net of nets[name]) {
            if (net.family === 'IPv4' && !net.internal) {
                results.push({ name, ip: net.address, mac: net.mac });
            }
        }
    }
    res.json({ success: true, data: results });
});
// API: Quick Status Check
server.get('/status', (req, res) => {
    res.json({ success: true, status: 'running', print_engine: currentPrintEngine });
});
// API: Get App Settings (Print Engine, etc.)
server.get('/settings', (req, res) => {
    res.json({
        success: true,
        data: {
            print_engine: currentPrintEngine
        }
    });
});
// API: Update App Settings
server.post('/settings', (req, res) => {
    const { print_engine } = req.body;
    if (print_engine === 'native' || print_engine === 'sumatra') {
        currentPrintEngine = print_engine;
        db.run(`INSERT OR REPLACE INTO settings (key, value) VALUES ('print_engine', ?)`, [print_engine], (err) => {
            if (err)
                console.error('Database save error for settings:', err);
        });
        console.log(`[HTTP] Print engine changed to: ${currentPrintEngine}`);
        res.json({
            success: true,
            message: `Print engine successfully set to ${print_engine}`,
            data: { print_engine: currentPrintEngine }
        });
    }
    else {
        res.status(400).json({ success: false, message: 'Invalid print_engine. Must be "native" or "sumatra".' });
    }
});
// API: Print Job Payload
// Expected: { jobs: [{ url: "...", category: "...", lebar_mm: 50, tinggi_mm: 30, qty?: 2, print_engine?: "native"|"sumatra" }] }
// API: Print Job Payload
// Expected: { jobs: [{ url: "...", category: "...", lebar_mm: 50, tinggi_mm: 30, qty?: 2, print_engine?: "native"|"sumatra" }] }
server.post('/print', async (req, res) => {
    const jobs = req.body.jobs;
    if (!jobs || !Array.isArray(jobs))
        return res.status(400).json({ success: false, message: 'Invalid payload' });
    try {
        for (let i = 0; i < jobs.length; i++) {
            const job = jobs[i];
            // 1. Use explicit printer_name or find mapped printer
            let mappedPrinter = (job.printer_name && job.printer_name !== 'system_default') ? job.printer_name : '';
            if (!mappedPrinter && job.category) {
                try {
                    mappedPrinter = await new Promise((resolve) => {
                        db.get('SELECT printer_name FROM mappings WHERE category = ?', [job.category], (err, row) => {
                            if (err || !row || !row.printer_name)
                                resolve('');
                            else
                                resolve(row.printer_name);
                        });
                    });
                }
                catch {
                    mappedPrinter = '';
                }
            }
            // 2. Baca QTY / jumlah salinan (default 1)
            const copies = Math.max(1, parseInt(job.qty || job.copies || 1, 10));
            console.log(`[Print] Job ${i + 1}/${jobs.length} -> Kategori: ${job.category || 'General'} | Printer: ${mappedPrinter || 'Default OS'} | Jumlah: ${copies} lembar`);
            // 3. Eksekusi pencetakan langsung dengan parameter copies ke printer driver
            await processPrintJob(job, mappedPrinter, copies);
            // Jeda antar job/dokumen berbeda (jika ada lebih dari 1 job) agar spooler printer thermal stabil
            if (i < jobs.length - 1) {
                await new Promise((r) => setTimeout(r, 1000));
            }
        }
        res.json({ success: true, message: 'Print jobs dispatched' });
    }
    catch (error) {
        console.error('Print error:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});
// API: Test Connection and Print
server.post('/test-connection', async (req, res) => {
    try {
        const { printer_name, test_mode, print_engine } = req.body;
        if (test_mode && printer_name) {
            console.log(`[HTTP] Test print requested for printer: ${printer_name}`);
            const testHtmlUrl = 'data:text/html;charset=utf-8,' + encodeURIComponent(`
        <div style="font-family: sans-serif; padding: 20px; text-align: center;">
          <h2 style="color: #059669;">✅ Test Print Berhasil</h2>
          <p>Koneksi antara Aplikasi Utama dan Print Service berjalan dengan baik.</p>
          <hr/>
          <p style="font-size: 12px; color: #666;">Waktu: ${new Date().toLocaleString()}</p>
          <p style="font-size: 12px; color: #666;">Target: ${printer_name}</p>
          <p style="font-size: 12px; color: #666;">Metode: ${print_engine || currentPrintEngine}</p>
        </div>
      `);
            const dummyJob = { url: testHtmlUrl, lebar_mm: 0, tinggi_mm: 0, print_engine };
            await processPrintJob(dummyJob, printer_name, 1);
            res.json({ success: true, message: 'Dokumen test print telah dikirim ke antrian printer: ' + printer_name });
        }
        else {
            res.json({ success: true, message: 'Print Service terhubung dengan baik (Ping OK).' });
        }
    }
    catch (error) {
        console.error('Test print error:', error);
        res.status(500).json({ success: false, message: error.message });
    }
});
/**
 * Print via Native Chromium / Electron webContents.print
 * Memberikan hasil 1:1 proporsional tanpa distorsi, cepat, dan tanpa file lock sementara.
 */
async function printViaNative(hiddenWindow, printerName, widthMm, heightMm, copies = 1) {
    return new Promise((resolve, reject) => {
        let finished = false;
        const timer = setTimeout(() => {
            if (!finished) {
                finished = true;
                reject(new Error('Native print timeout after 20s'));
            }
        }, 20000);
        const validCopies = Math.max(1, parseInt(copies || 1, 10));
        const printOptions = {
            silent: true,
            printBackground: true,
            color: true,
            margins: {
                marginType: 'none',
            },
            preferCSSPageSize: true,
            copies: validCopies,
        };
        if (printerName && printerName !== 'system_default') {
            printOptions.deviceName = printerName;
        }
        if (widthMm > 0 && heightMm > 0) {
            printOptions.pageSize = {
                width: Math.round(widthMm * 1000), // Micron
                height: Math.round(heightMm * 1000),
            };
        }
        console.log(`[PrintJob-Native] Sending to printer spooler:`, {
            printer: printerName || 'Default OS',
            widthMm,
            heightMm,
            copies: validCopies
        });
        hiddenWindow.webContents.print(printOptions, (success, failureReason) => {
            if (finished)
                return;
            finished = true;
            clearTimeout(timer);
            if (!success) {
                reject(new Error(`Native print error: ${failureReason}`));
            }
            else {
                console.log(`[PrintJob-Native] Spooler accepted print job (${validCopies} lembar).`);
                resolve();
            }
        });
    });
}
/**
 * Print via SumatraPDF (pdf-to-printer)
 * Alternatif / Fallback jika driver printer tertentu membutuhkan konversi PDF eksternal.
 */
async function printViaSumatra(hiddenWindow, printerName, widthMm, heightMm, copies = 1) {
    const validCopies = Math.max(1, parseInt(copies || 1, 10));
    const printOptions = {
        printBackground: true,
        preferCSSPageSize: true,
        marginsType: 1, // No margin
    };
    if (widthMm > 0 && heightMm > 0) {
        printOptions.pageSize = {
            width: Math.round(widthMm * 1000),
            height: Math.round(heightMm * 1000),
        };
    }
    const pdfBuffer = await hiddenWindow.webContents.printToPDF(printOptions);
    const tempPath = path.join(electron_1.app.getPath('temp'), `print_pdf_${Date.now()}_${Math.random().toString(36).substr(2, 5)}.pdf`);
    fs_1.default.writeFileSync(tempPath, pdfBuffer);
    try {
        const ptp = require('pdf-to-printer');
        const ptpOptions = {
            scale: 'noscale',
            pages: '1',
            copies: validCopies,
        };
        if (printerName && printerName !== 'system_default') {
            ptpOptions.printer = printerName;
        }
        console.log(`[PrintJob-Sumatra] Dispatching to SumatraPDF:`, {
            printer: printerName || 'Default OS',
            tempPath,
            copies: validCopies
        });
        await ptp.print(tempPath, ptpOptions);
    }
    finally {
        setTimeout(() => {
            try {
                if (fs_1.default.existsSync(tempPath))
                    fs_1.default.unlinkSync(tempPath);
            }
            catch (e) { }
        }, 3000);
    }
}
async function processPrintJob(job, printerName, copies = 1) {
    return new Promise((resolve, reject) => {
        let hiddenWindow = new electron_1.BrowserWindow({
            show: false,
            webPreferences: { nodeIntegration: false, contextIsolation: true }
        });
        let targetUrl = job.url;
        let tempHtmlPath = '';
        const widthMm = job.lebar_mm || 0;
        const heightMm = job.tinggi_mm || 0;
        const validCopies = Math.max(1, parseInt(copies || 1, 10));
        if (job.url && job.url.startsWith('data:image')) {
            tempHtmlPath = path.join(electron_1.app.getPath('temp'), `print_${Date.now()}_${Math.random().toString(36).substr(2, 5)}.html`);
            const pageSizeCss = (widthMm > 0 && heightMm > 0) ? `${widthMm}mm ${heightMm}mm` : 'auto';
            const htmlContent = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <style>
    @page {
      size: ${pageSizeCss};
      margin: 0mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background: #fff;
    }
    img {
      width: 100%;
      height: 100%;
      object-fit: fill;
      display: block;
      margin: 0;
      padding: 0;
    }
  </style>
</head>
<body>
  <img src="${job.url}" />
</body>
</html>`;
            fs_1.default.writeFileSync(tempHtmlPath, htmlContent, 'utf-8');
            targetUrl = 'file:///' + tempHtmlPath.replace(/\\/g, '/');
        }
        const cleanup = () => {
            // Delay penutupan window agar Windows Spooler sempat membaca data render Chromium secara tuntas
            setTimeout(() => {
                if (tempHtmlPath && fs_1.default.existsSync(tempHtmlPath)) {
                    try {
                        fs_1.default.unlinkSync(tempHtmlPath);
                    }
                    catch (e) { }
                }
                if (hiddenWindow) {
                    try {
                        hiddenWindow.close();
                    }
                    catch (e) { }
                    hiddenWindow = null;
                }
            }, 1000);
        };
        hiddenWindow.loadURL(targetUrl).then(async () => {
            try {
                // Jika halaman HTML eksternal dimuat, suntikkan CSS cetak presisi
                if (widthMm > 0 && heightMm > 0) {
                    try {
                        await hiddenWindow.webContents.insertCSS(`
              @page { size: ${widthMm}mm ${heightMm}mm !important; margin: 0 !important; }
              html, body { margin: 0 !important; padding: 0 !important; width: 100% !important; height: 100% !important; overflow: hidden !important; }
              img { width: 100% !important; height: 100% !important; object-fit: fill !important; display: block !important; margin: 0 !important; }
            `);
                    }
                    catch (e) { }
                }
                // Tentukan engine: per-job preference overrides global setting
                const targetEngine = (job.print_engine === 'native' || job.print_engine === 'sumatra')
                    ? job.print_engine
                    : currentPrintEngine;
                console.log(`[PrintJob] Engine: ${targetEngine} (Global: ${currentPrintEngine}), Printer: ${printerName || 'Default OS'}, Qty: ${validCopies} lembar, Size: ${widthMm}x${heightMm}mm`);
                if (targetEngine === 'sumatra') {
                    // Direct SumatraPDF
                    await printViaSumatra(hiddenWindow, printerName, widthMm, heightMm, validCopies);
                }
                else {
                    // Default: Native Print with automatic fallback to SumatraPDF
                    try {
                        await printViaNative(hiddenWindow, printerName, widthMm, heightMm, validCopies);
                    }
                    catch (nativeErr) {
                        console.warn(`[PrintJob] Native print error (${nativeErr.message}). Otomatis beralih (fallback) ke SumatraPDF...`);
                        await printViaSumatra(hiddenWindow, printerName, widthMm, heightMm, validCopies);
                    }
                }
                cleanup();
                resolve();
            }
            catch (err) {
                cleanup();
                reject(err);
            }
        }).catch((err) => {
            cleanup();
            reject(err);
        });
    });
}
server.listen(18181, () => {
    console.log('[HTTP] Print Service API running on port 18181');
});
// --- Electron App Lifecycle ---
const iconPath = path.join(__dirname, '../dist/favicon.ico');
function createWindow() {
    mainWindow = new electron_1.BrowserWindow({
        width: 800,
        height: 600,
        title: 'ID-GROW Print Service',
        icon: iconPath,
        webPreferences: {
            nodeIntegration: true,
            contextIsolation: false,
        },
        show: false // start hidden
    });
    mainWindow.setMenuBarVisibility(false);
    if (isDev) {
        mainWindow.loadURL('http://localhost:3050');
        mainWindow.show();
    }
    else {
        mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
        mainWindow.once('ready-to-show', () => {
            if (!launchHidden)
                mainWindow?.show();
        });
    }
    mainWindow.on('close', (event) => {
        event.preventDefault();
        mainWindow?.hide();
    });
}
function createTray() {
    // Gunakan nativeImage untuk memuat icon dari dalam file asar
    const { nativeImage } = require('electron');
    const icon = nativeImage.createFromPath(iconPath);
    tray = new electron_1.Tray(icon);
    const contextMenu = electron_1.Menu.buildFromTemplate([
        { label: 'Show Dashboard', click: () => { mainWindow?.show(); } },
        { type: 'separator' },
        { label: 'Quit', click: () => {
                mainWindow?.destroy(); // Force close
                electron_1.app.quit();
            } }
    ]);
    tray.setToolTip('Klinik Print Service');
    tray.setContextMenu(contextMenu);
    tray.on('click', () => {
        mainWindow?.show();
    });
}
// --- Auto Start Up (jalan sendiri saat PC dinyalakan) ---
// Windows installan (NSIS): kunci Registry HKCU\...\Run dikelola sendiri karena
// electron-builder tidak punya opsi runAtLogin untuk target NSIS, dan path
// instalannya stabil. Mode development Windows tidak didaftarkan (path
// electron.exe di node_modules tidak boleh ikut nyalakan PC).
// macOS/Linux: pakai API login item Electron.
function manageViaRegistry() {
    return process.platform === 'win32' && electron_1.app.isPackaged;
}
function appLaunchCommand() {
    // --hidden -> saat auto-start aplikasi langsung masuk system tray,
    // tanpa menampilkan jendela dashboard.
    return '"' + process.execPath + '" --hidden';
}
function regEscape(v) {
    // Format file .reg: backslash digandakan, tanda kutip diekscape \"
    return v.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}
function readRunKeyExists() {
    try {
        const { execFileSync } = require('child_process');
        execFileSync('reg.exe', ['query',
            'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
            '/v', electron_1.app.name], { windowsHide: true, stdio: 'ignore' });
        return true;
    }
    catch {
        return false; // exit code != 0 = kunci belum ada
    }
}
function ensureRunKey() {
    try {
        const { execFileSync } = require('child_process');
        const tmpReg = path.join(electron_1.app.getPath('temp'), 'idgrow_print_autostart.reg');
        const lines = [
            'Windows Registry Editor Version 5.00',
            '',
            '[HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Run]',
            '"' + electron_1.app.name + '"="' + regEscape(appLaunchCommand()) + '"',
            '',
        ];
        fs_1.default.writeFileSync(tmpReg, lines.join('\r\n'), 'ascii');
        execFileSync('reg.exe', ['import', tmpReg], { windowsHide: true, stdio: 'ignore' });
        try {
            fs_1.default.unlinkSync(tmpReg);
        }
        catch { /* biarkan */ }
        return true;
    }
    catch (err) {
        console.error('[AutoStart] Gagal menulis kunci Registry:', err);
        return false;
    }
}
function removeRunKey() {
    try {
        const { execFileSync } = require('child_process');
        execFileSync('reg.exe', ['delete',
            'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
            '/v', electron_1.app.name, '/f'], { windowsHide: true, stdio: 'ignore' });
        return true;
    }
    catch {
        return true; // kunci tidak ada = memang sudah off
    }
}
function readAutoStartState() {
    if (manageViaRegistry()) {
        return { supported: true, openAtLogin: readRunKeyExists() };
    }
    if (process.platform === 'darwin' || process.platform === 'linux') {
        return { supported: true, openAtLogin: Boolean(electron_1.app.getLoginItemSettings().openAtLogin) };
    }
    return { supported: false, openAtLogin: false }; // Windows development
}
function writeAutoStartState(enable) {
    if (manageViaRegistry()) {
        return enable ? ensureRunKey() : removeRunKey();
    }
    if (process.platform === 'darwin' || process.platform === 'linux') {
        try {
            electron_1.app.setLoginItemSettings({
                openAtLogin: enable,
                openAsHidden: enable,
                args: enable ? ['--hidden'] : [],
            });
            return true;
        }
        catch (err) {
            console.error('[AutoStart] Gagal mengubah login item:', err);
            return false;
        }
    }
    return false;
}
function setupAutoStartIpc() {
    electron_1.ipcMain.handle('app:get-autostart', () => readAutoStartState());
    electron_1.ipcMain.handle('app:set-autostart', (_event, enable) => {
        const ok = writeAutoStartState(Boolean(enable));
        return { success: ok, state: readAutoStartState() };
    });
}
function setupPrintEngineIpc() {
    electron_1.ipcMain.handle('app:get-print-engine', () => currentPrintEngine);
    electron_1.ipcMain.handle('app:set-print-engine', (_event, engine) => {
        if (engine === 'native' || engine === 'sumatra') {
            currentPrintEngine = engine;
            db.run(`INSERT OR REPLACE INTO settings (key, value) VALUES ('print_engine', ?)`, [engine]);
            return { success: true, engine: currentPrintEngine };
        }
        return { success: false, engine: currentPrintEngine };
    });
}
const gotTheLock = electron_1.app.requestSingleInstanceLock();
if (!gotTheLock) {
    electron_1.app.quit();
}
else {
    electron_1.app.whenReady().then(() => {
        setupAutoStartIpc();
        setupPrintEngineIpc();
        createWindow();
        createTray();
        electron_1.app.on('activate', () => {
            if (electron_1.BrowserWindow.getAllWindows().length === 0)
                createWindow();
        });
    });
}
