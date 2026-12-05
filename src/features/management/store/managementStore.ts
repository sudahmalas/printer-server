import { defineStore } from 'pinia';
import { ref, watch } from 'vue';
import axios from 'axios';
import client from '../../../api/client';
import Echo from 'laravel-echo';
import Pusher from 'pusher-js';

declare global {
  interface Window {
    Pusher: any;
    Echo: any;
  }
}

export interface ServerPrintCategory {
  code: string;
  kategori: string;
  lebar_mm: number;
  tinggi_mm: number;
  template_count: number;
  sample_names: string[];
  label: string;
}

export const useManagementStore = defineStore('management', () => {
  // Configs
  const serviceName = ref(localStorage.getItem('service_name') || 'Loket Pendaftaran 1');
  const machineName = ref(localStorage.getItem('machine_name') || 'PC-LOKET-01');
  const localIp = ref(localStorage.getItem('local_ip') || '127.0.0.1');
  const macAddress = ref(localStorage.getItem('mac_address') || '');
  const mainAppUrl = ref(localStorage.getItem('main_app_url') || 'http://localhost:8030');

  // WebSocket / Cloud Online variables (default ON)
  const enableOnlineMode = ref(localStorage.getItem('enable_online') !== 'false');
  const apiKey = ref(localStorage.getItem('api_key') || '');
  const connectedChannel = ref('');

  // App States
  const printers = ref<any[]>([]);
  const isLoadingCategories = ref(false);

  let initialServerCategories: ServerPrintCategory[] = [];
  try {
    const cachedCats = localStorage.getItem('printer_server_categories');
    if (cachedCats) {
      const parsedCats = JSON.parse(cachedCats);
      if (Array.isArray(parsedCats)) {
        initialServerCategories = parsedCats;
      }
    }
  } catch {
    initialServerCategories = [];
  }
  const serverCategories = ref<ServerPrintCategory[]>(initialServerCategories);

  const defaultMappings = [{ category: 'Default', printer_name: '' }];
  let initialMappings = defaultMappings;
  try {
    const storedMappings = localStorage.getItem('printer_mappings');
    if (storedMappings) {
      const parsed = JSON.parse(storedMappings);
      if (Array.isArray(parsed)) {
        initialMappings = parsed;
      }
    }
  } catch (e) {
    console.error('Failed to parse printer mappings from local storage', e);
  }
  const mappings = ref<any[]>(initialMappings);
  
  const logs = ref<any[]>([]);
  const isOnlineConnected = ref(false);
  const isServerRunning = ref(false);

  const printEngine = ref<'sumatra'>('sumatra');

  // Watchers to persist values
  watch(serviceName, (val) => localStorage.setItem('service_name', val));
  watch(machineName, (val) => localStorage.setItem('machine_name', val));
  watch(localIp, (val) => localStorage.setItem('local_ip', val));
  watch(macAddress, (val) => localStorage.setItem('mac_address', val));
  watch(mainAppUrl, (val) => {
    localStorage.setItem('main_app_url', val);
  });
  watch(enableOnlineMode, (val) => {
    localStorage.setItem('enable_online', val.toString());
    if (val) {
      connectEcho();
    } else {
      disconnectEcho();
    }
  });
  watch(apiKey, (val) => localStorage.setItem('api_key', val));
  watch(mappings, (val) => {
    localStorage.setItem('printer_mappings', JSON.stringify(val));
  }, { deep: true });
  watch(printEngine, () => {
    localStorage.setItem('print_engine', 'sumatra');
  });

  // --- Auto start-up (login item OS) ---
  const autoStartSupported = ref(false);
  const autoStartEnabled = ref(false);

  function ipc(): any {
    // nodeIntegration aktif di main window (electron/main.ts) -> require tersedia
    try {
      return (window as any).require ? (window as any).require('electron').ipcRenderer : null;
    } catch {
      return null;
    }
  }

  async function refreshAutoStart(): Promise<void> {
    const ipcRenderer = ipc();
    if (!ipcRenderer) return; // browser mode (vite dev tanpa Electron)
    try {
      const res = await ipcRenderer.invoke('app:get-autostart');
      autoStartSupported.value = !!res?.supported;
      autoStartEnabled.value = !!res?.openAtLogin;
    } catch (err: any) {
      addLog(`[System] Gagal membaca status auto-startup: ${err.message}`, 'error');
    }
  }

  async function setAutoStart(enable: boolean): Promise<boolean> {
    const ipcRenderer = ipc();
    if (!ipcRenderer) {
      addLog('[System] Auto-startup hanya tersedia di aplikasi desktop (Electron).', 'error');
      return false;
    }
    try {
      const res = await ipcRenderer.invoke('app:set-autostart', enable);
      if (res?.success) {
        autoStartEnabled.value = !!res?.state?.openAtLogin;
        addLog(`[System] Auto-startup ${res.state.openAtLogin ? 'diaktifkan' : 'dinonaktifkan'} saat Windows dinyalakan.`, 'success');
        return true;
      }
      addLog('[System] Gagal mengubah pengaturan auto-startup di OS.', 'error');
      await refreshAutoStart(); // sinkronkan UI dengan kondisi OS sebenarnya
      return false;
    } catch (err: any) {
      addLog(`[System] Gagal mengubah auto-startup: ${err.message}`, 'error');
      return false;
    }
  }

  async function refreshPrintEngine(): Promise<void> {
    localStorage.setItem('print_engine', 'sumatra');
    printEngine.value = 'sumatra';
  }

  // Pusher / Echo instance & Worklist HTTP/HTTPS polling relay fallback
  let echoInstance: any = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let isPollingTick = false;

  function addLog(message: string, type: 'info' | 'success' | 'error' = 'info') {
    const timestamp = new Date().toLocaleTimeString();
    logs.value.unshift({ timestamp, message, type });
    if (logs.value.length > 200) {
      logs.value.pop();
    }
  }

  function stopWorklistPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    isPollingTick = false;
  }

  async function runWorklistPollTick() {
    if (isPollingTick || !enableOnlineMode.value || !apiKey.value || !mainAppUrl.value) return;
    isPollingTick = true;
    const baseUrl = mainAppUrl.value.replace(/\/+$/, '');
    try {
      const res = await axios.get(`${baseUrl}/api/inventaris/label/print-services/poll`, {
        headers: {
          'X-Client-Key': apiKey.value,
          Accept: 'application/json',
        },
        timeout: 8000,
      });

      if (!isOnlineConnected.value) {
        isOnlineConnected.value = true;
        addLog('[Relay] Terhubung ke antrean cetak Worklist Inventaris (HTTP/HTTPS Polling).', 'success');
      }

      if (res.data?.data?.service_name) {
        serviceName.value = res.data.data.service_name;
      }

      const batches = Array.isArray(res.data?.data?.batches) ? res.data.data.batches : [];
      for (const batch of batches) {
        const jobList = Array.isArray(batch?.jobs) ? batch.jobs : [];
        if (jobList.length === 0) continue;
        const totalLembar = jobList.reduce(
          (acc: number, j: any) => acc + Math.max(1, parseInt(j.qty || j.copies || 1, 10)),
          0
        );
        addLog(`[Relay] Menerima batch ${batch.batch_id || '-'}: ${jobList.length} item (${totalLembar} lembar).`, 'info');
        try {
          await client.post('/print', { jobs: jobList });
          addLog(`[Relay] Batch ${batch.batch_id || '-'} berhasil dicetak ke printer fisik.`, 'success');
        } catch (printErr: any) {
          addLog(`[Relay] Gagal mencetak batch ${batch.batch_id || '-'}: ${printErr?.message}`, 'error');
        }
      }
    } catch (err: any) {
      const status = err?.response?.status;
      if (isOnlineConnected.value) {
        isOnlineConnected.value = false;
      }
      if (status === 401 || status === 403 || status === 404) {
        addLog(`[Relay] Polling Worklist dihentikan (HTTP ${status}): ${err?.response?.data?.message || err.message}`, 'error');
        stopWorklistPolling();
      }
    } finally {
      isPollingTick = false;
    }
  }

  function startWorklistPolling() {
    stopWorklistPolling();
    addLog('[Relay] Mengaktifkan Worklist HTTP/HTTPS Relay Polling (interval 2.5 detik)...', 'info');
    runWorklistPollTick();
    pollTimer = setInterval(runWorklistPollTick, 2500);
  }

  async function connectEcho() {
    if (!enableOnlineMode.value) {
      addLog('[WebSocket] Mode Online nonaktif. Aktifkan Online Mode di Server Config untuk menerima cetak jarak jauh.', 'info');
      return;
    }

    if (!apiKey.value) {
      addLog('[WebSocket] API Key kosong. Masukkan API Key di Server Config untuk terhubung.', 'error');
      return;
    }

    if (echoInstance) {
      disconnectEcho();
    }
    stopWorklistPolling();

    const baseUrl = (mainAppUrl.value || '').replace(/\/+$/, '');
    try {
      addLog('[WebSocket] Mengambil konfigurasi Pusher dari server utama...', 'info');
      const res = await axios.post(`${baseUrl}/api/print-service/connect-info`, {
        api_key: apiKey.value
      });

      if (!res.data.success) {
        addLog(`[WebSocket] Gagal mendapatkan config Pusher: ${res.data.message}`, 'error');
        return;
      }

      const info = res.data.data;
      connectedChannel.value = info.channel;
      serviceName.value = info.service_name;

      window.Pusher = Pusher;

            // pusher.com & soketi (self-hosted). Fallback ke reverb bila server masih kirim config reverb.
            if (info.pusher) {
              const isHttps = (info.pusher.scheme || 'https') === 'https';
              const port = parseInt(info.pusher.port) || (isHttps ? 443 : 80);
              const customHost = info.pusher.host && !info.pusher.host.includes('pusher.com') ? info.pusher.host : null;

              const echoConfig: any = {
                broadcaster: 'pusher',
                key: info.pusher.key,
                cluster: info.pusher.cluster || 'mt1',
                forceTLS: isHttps,
                enabledTransports: ['ws', 'wss'],
              };

              if (customHost) {
                // Konfigurasi Soketi / Self-hosted Pusher Alternative
                echoConfig.wsHost = customHost;
                echoConfig.wsPort = port;
                echoConfig.wssPort = port;
                echoConfig.disableStats = true;
                addLog(`[WebSocket] Menghubungkan ke Soketi / Custom Host: ${customHost}:${port} (${info.pusher.scheme || 'http'})`, 'info');
              } else {
                // Official Pusher.com
                echoConfig.wsPort = 443;
                echoConfig.wssPort = 443;
                addLog(`[WebSocket] Menghubungkan ke Pusher.com (Cluster: ${info.pusher.cluster || 'ap1'})`, 'info');
              }

              echoInstance = new Echo(echoConfig);
            } else if (info.reverb) {
              echoInstance = new Echo({
                broadcaster: 'reverb',
                key: info.reverb.key,
                wsHost: info.reverb.host,
                wsPort: parseInt(info.reverb.port),
                wssPort: parseInt(info.reverb.port),
                forceTLS: info.reverb.scheme === 'https',
                enabledTransports: ['ws', 'wss'],
              });
            } else {
              addLog('[WS] Server tidak mengirim config pusher/reverb', 'error');
              return;
            }

            async function sendAck(messageId: string, status: 'synced' | 'failed', errorMessage: string | null = null) {
              if (!messageId || !mainAppUrl.value || !apiKey.value) return;
              try {
                await axios.post(`${mainAppUrl.value}/api/v1/client/ack`, {
                  message_id: messageId,
                  status: status,
                  error_message: errorMessage
                }, {
                  headers: {
                    'X-Client-Key': apiKey.value,
                    'Content-Type': 'application/json'
                  }
                });
                if (status === 'synced') {
                  addLog(`[ACK] Status job ${messageId.substring(0, 8)}... berhasil diupdate ke SYNCED`, 'info');
                }
              } catch (ackErr: any) {
                console.warn('Failed to send ACK to WebHost:', ackErr?.message);
              }
            }

            async function syncPendingJobs() {
              if (!enableOnlineMode.value || !apiKey.value || !mainAppUrl.value) return;
              try {
                const res = await axios.get(`${mainAppUrl.value}/api/v1/client/sync`, {
                  headers: { 'X-Client-Key': apiKey.value }
                });

                if (res.data?.success && Array.isArray(res.data.data) && res.data.data.length > 0) {
                  addLog(`[Sync] Mengambil ${res.data.data.length} antrian offline tertunda...`, 'info');
                  for (const item of res.data.data) {
                    try {
                      const printPayload = item.payload?.jobs ? item.payload : { jobs: item.payload };
                      await client.post('/print', printPayload);
                      await sendAck(item.id, 'synced');
                    } catch (itemErr: any) {
                      await sendAck(item.id, 'failed', itemErr.message);
                    }
                  }
                  addLog('[Sync] Semua antrian offline berhasil dicetak!', 'success');
                }
              } catch (err: any) {
                console.warn('[Sync] Offline check notice:', err?.message);
              }
            }

            echoInstance.connector.pusher.connection.bind('connected', () => {
              isOnlineConnected.value = true;
              addLog('[WebSocket] Terhubung ke Host Real-Time!', 'success');
              syncPendingJobs();
            });

            echoInstance.connector.pusher.connection.bind('disconnected', () => {
              isOnlineConnected.value = false;
              addLog('[WebSocket] Koneksi terputus dari Pusher/Reverb', 'error');
            });

            const handlePrintDispatch = async (e: any) => {
              const messageId = e?.id || e?.message_id || null;
              try {
                const printPayload = e?.payload ? e.payload : (e?.jobs ? { jobs: e.jobs } : e);
                const jobList = Array.isArray(printPayload?.jobs) ? printPayload.jobs : [];
                const totalLembar = jobList.reduce((acc: number, j: any) => acc + Math.max(1, parseInt(j.qty || j.copies || 1, 10)), 0);
                addLog(`[WebSocket] Menerima instruksi cetak: ${jobList.length} jenis label (Total: ${totalLembar} lembar).`, 'info');
                await client.post('/print', printPayload);
                addLog(`[WebSocket] Berhasil mengirim ${totalLembar} lembar ke printer fisik.`, 'success');

                // Kirim ACK konfirmasi ke WebHost agar status berubah ke SYNCED
                if (messageId) {
                  await sendAck(messageId, 'synced');
                }
              } catch (err: any) {
                addLog(`[WebSocket] Gagal memproses instruksi cetak: ${err.message}`, 'error');
                if (messageId) {
                  await sendAck(messageId, 'failed', err.message);
                }
              }
            };

            echoInstance.channel(connectedChannel.value)
              .listen('PrintJobDispatched', handlePrintDispatch)
              .listen('.PrintJobDispatched', handlePrintDispatch)
              .listen('App\\Events\\PrintJobDispatched', handlePrintDispatch)
              .listen('.App\\Events\\PrintJobDispatched', handlePrintDispatch)
              .listen('client.payload.received', handlePrintDispatch)
              .listen('.client.payload.received', handlePrintDispatch);
    } catch (err: any) {
      const status = err?.response?.status;
      if (status === 404 || status === 405) {
        addLog('[Relay] Server tidak memakai Pusher (Worklist mode), beralih ke Polling Relay.', 'info');
        startWorklistPolling();
        return;
      }
      const msg = err.response?.data?.message || err.message;
      addLog(`[WebSocket] Gagal inisialisasi Echo: ${msg}`, 'error');
    }
  }

  function disconnectEcho() {
    stopWorklistPolling();
    if (echoInstance) {
      try {
        if (connectedChannel.value) {
          echoInstance.leaveChannel(connectedChannel.value);
        }
        if (echoInstance.connector && echoInstance.connector.pusher) {
          echoInstance.connector.pusher.disconnect();
        }
        echoInstance.disconnect();
      } catch (e) {
        console.error('Error disconnecting echo', e);
      }
      echoInstance = null;
      isOnlineConnected.value = false;
      addLog('[WebSocket] Koneksi WebSocket dimatikan.', 'info');
    } else {
      isOnlineConnected.value = false;
    }
  }

  async function fetchServerCategories(logResult = false): Promise<ServerPrintCategory[]> {
    const baseUrl = (mainAppUrl.value || '').trim().replace(/\/+$/, '');
    if (!baseUrl) return serverCategories.value;

    isLoadingCategories.value = true;
    try {
      const res = await axios.get(`${baseUrl}/api/inventaris/label/print-services/categories`, {
        headers: { Accept: 'application/json' },
        timeout: 6000,
      });
      const list = Array.isArray(res.data?.data) ? res.data.data : [];
      serverCategories.value = list;
      localStorage.setItem('printer_server_categories', JSON.stringify(list));
      if (logResult) {
        addLog(`[Server] Memuat ${list.length} profil kategori cetak dari server.`, 'success');
      }
      return list;
    } catch (err: any) {
      if (logResult) {
        addLog(`[Server] Gagal memuat kategori cetak dari server (${baseUrl}): ${err?.message}`, 'error');
      }
      return serverCategories.value;
    } finally {
      isLoadingCategories.value = false;
    }
  }

  async function fetchPrinters() {
    try {
      const res = await client.get('/printers');
      if (res.data.success) {
        printers.value = res.data.data || [];
        isServerRunning.value = true;
        addLog(`[System] Berhasil membaca ${printers.value.length} printer di OS Windows`, 'success');
      }
    } catch (err: any) {
      isServerRunning.value = false;
      addLog(`[System] Gagal menghubungi Local Print Server: ${err.message}`, 'error');
    }
    void fetchServerCategories(false);
  }

  async function checkServerStatus() {
    try {
      const res = await client.get('/status');
      isServerRunning.value = res.data.success || res.data.service === 'running';
    } catch {
      isServerRunning.value = false;
    }
  }

  async function saveLocalMappingsOnly() {
    try {
      await client.post('/mappings', {
        mappings: mappings.value.map((m) => ({
          category: m.category || 'Default',
          printer_name: m.printer_name || '',
        })),
      });
      addLog('[Local] Mapping printer tersimpan ke SQLite lokal (mode lokal tanpa server/WebSocket).', 'success');
      return { success: true, message: 'Mapping printer lokal berhasil disimpan.' };
    } catch (localErr: any) {
      const msg = localErr?.message || 'Gagal menyimpan ke SQLite lokal';
      addLog(`[Local] Gagal menyimpan mapping lokal: ${msg}`, 'error');
      return { success: false, message: msg };
    }
  }

  async function syncToServer() {
    try {
      // 1. Selalu simpan mapping ke SQLite lokal printer_service
      await saveLocalMappingsOnly();

      if (!apiKey.value || !mainAppUrl.value) {
        return {
          success: true,
          message: 'Mapping printer lokal berhasil disimpan (tanpa sinkronisasi server).',
        };
      }

      const payload = {
        api_key: apiKey.value,
        service_name: serviceName.value,
        machine_name: machineName.value,
        ip_address: localIp.value,
        mac_address: macAddress.value,
        printers: mappings.value
          .filter(m => m.printer_name && m.printer_name.trim() !== '')
          .map(m => ({
            printer_name: m.printer_name,
            target_labels: m.category ? m.category.split(',').map((s: string) => s.trim()).filter(Boolean) : []
          }))
      };

      const baseUrl = mainAppUrl.value.replace(/\/+$/, '');
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };

      let res;
      try {
        res = await axios.post(`${baseUrl}/api/print-service/register`, payload, { headers });
      } catch (firstErr: any) {
        const firstStatus = firstErr?.response?.status;
        if (firstStatus === 404 || firstStatus === 405) {
          res = await axios.post(`${baseUrl}/api/inventaris/label/print-services/register`, payload, { headers });
        } else {
          throw firstErr;
        }
      }

      if (res.data?.data?.service_name) {
        serviceName.value = res.data.data.service_name;
        addLog(`[Sync] Nama service sinkron dari server: "${serviceName.value}"`, 'info');
      }

      addLog(`[Sync] Sinkronisasi ke server utama berhasil: ${res.data.message}`, 'success');
      
      // Update koneksi WebSocket / Polling setelah berhasil simpan
      if (enableOnlineMode.value) {
        connectEcho();
      } else {
        disconnectEcho();
      }

      return { success: true, message: res.data.message };
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message;
      addLog(`[Sync] Sinkronisasi ke server gagal: ${msg}`, 'error');
      return { success: false, message: msg };
    }
  }

  async function unregisterFromServer() {
    try {
      const payload = {
        api_key: apiKey.value,
        mac_address: macAddress.value
      };

      const baseUrl = mainAppUrl.value.replace(/\/+$/, '');
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      };

      let res;
      try {
        res = await axios.post(`${baseUrl}/api/print-service/unregister`, payload, { headers });
      } catch (firstErr: any) {
        const firstStatus = firstErr?.response?.status;
        if (firstStatus === 404 || firstStatus === 405) {
          res = await axios.post(`${baseUrl}/api/inventaris/label/print-services/unregister`, payload, { headers });
        } else {
          throw firstErr;
        }
      }

      addLog(`[System] Service berhasil dihapus dari server utama.`, 'success');
      
      // Putuskan koneksi WebSocket / Polling jika dihapus dari server
      disconnectEcho();
      enableOnlineMode.value = false;

      return { success: true, message: res.data?.message || 'Berhasil dihapus' };
    } catch (err: any) {
      const msg = err.response?.data?.message || err.message;
      addLog(`[System] Gagal menghapus service dari server: ${msg}`, 'error');
      return { success: false, message: msg };
    }
  }

  return {
    serviceName,
    machineName,
    localIp,
    macAddress,
    mainAppUrl,
    enableOnlineMode,
    autoStartSupported,
    autoStartEnabled,
    refreshAutoStart,
    setAutoStart,
    printEngine,
    refreshPrintEngine,
    apiKey,
    connectedChannel,
    printers,
    serverCategories,
    isLoadingCategories,
    mappings,
    logs,
    isOnlineConnected,
    isServerRunning,
    addLog,
    connectEcho,
    disconnectEcho,
    fetchServerCategories,
    fetchPrinters,
    checkServerStatus,
    saveLocalMappingsOnly,
    syncToServer,
    unregisterFromServer
  };
});
