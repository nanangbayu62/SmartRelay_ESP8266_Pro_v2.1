# Smart Relay ESP8266 Pro v2.1 (Wemos D1 Mini + Android APK)

Sistem kontrol saklar & relay pintar berbasis **ESP8266 (Wemos D1 Mini)** dengan antarmuka aplikasi Android (**Capacitor**) yang mendukung kontrol lokal maupun jarak jauh melalui **EMQX Cloud MQTT (TLS/WSS)**.

---

## ✨ Fitur Utama v2.1

1. **6 Mode Hardware Fleksibel (Tanpa Edit Kode Ulang):**
   * `0` (**AUTO**): Otomatis mendeteksi 4CH Direct Pin atau 8CH PCF8574 I2C (`0x20–0x27`).
   * `4` (**4CH Direct**): Pin langsung `D1`, `D2`, `D5`, `D6` (tanpa modul I2C).
   * `8` (**8CH PCF8574 Full**): 8 channel relay penuh pada ekspander I2C (`P0–P7`).
   * `84` (**4CH PCF8574 Combo**): 4 relay (`P0–P3`) + 4 saklar dinding fisik (`P4–P7`).
   * `16` (**16CH PCF8575 Full**): 16 channel relay penuh (`P00–P17`).
   * `168` (**8CH PCF8575 Combo**): 8 relay (`P00–P07`) + 8 saklar dinding fisik (`P10–P17`).
   * *Saklar fisik pada mode Combo dilengkapi debounce `60ms` & logika **State-Change Flip** yang sinkron dua arah dengan APK dan MQTT.*

2. **Pemulihan Listrik Padam & Penyimpanan LittleFS:**
   * Menyimpan seluruh konfigurasi di memori internal (`/hwmode.json`, `/pinmodes.json`, `/state.json`, `/schedules.json`, `/wifi.json`, `/mqtt.json`).
   * **Last State Restore:** Mengembalikan status relay terakhir segera setelah listrik menyala.
   * **Schedule Catch-Up:** Mengeksekusi jadwal yang terlewat secara otomatis begitu waktu NTP / HP tersinkronisasi.

3. **Penjadwalan Otomatis & Hardware Timer Mandiri:**
   * Hingga **100 jadwal otomatis** presisi detik (`HH:MM:SS` WIB) dengan pilihan hari berulang & saklar aktif/nonaktif.
   * **Hardware Timer:** Fitur *Pulse* (detik) dan *Auto-OFF* (menit) yang berjalan mandiri di ESP8266.

4. **Smart Dual WiFi (`WIFI_AP_STA` - Opsi B):**
   * Hotspot darurat unik `SmartRelay_AP_XXXX` (Pass: `12345678`, IP: `192.168.4.1`) & mDNS `http://smartrelay-xxxx.local`.
   * AP otomatis mati `5 detik` setelah WiFi rumah terhubung, dan otomatis hidup kembali jika koneksi WiFi terputus `>15 detik` (atau tahan pin `D3` ke `GND` selama `3 detik`).

5. **Aplikasi Android Multi-Device (Capacitor):**
   * Grid kartu dinamis (4, 8, atau 16 kartu) dengan pengaturan nama & logika relay (`ON LOW` / `ON HIGH`) per channel.
   * Dukungan **Multi-Device Tabs** untuk mengontrol banyak perangkat ESP8266 dalam satu koneksi broker EMQX.
   * Deteksi jalur otomatis: `http://192.168.4.1` → `mDNS / IP Lokal` → `EMQX Cloud WSS (Port 8084)`.

---

🔌 Wiring Hardware (Wemos D1 Mini)


Pin Wemos D1 Mini	GPIO	Fungsi
D1	GPIO 5	SCL (Mode I2C) / Relay CH 1 (Mode 4 Direct)
D2	GPIO 4	SDA (Mode I2C) / Relay CH 2 (Mode 4 Direct)
D5	GPIO 14	Relay CH 3 (Mode 4 Direct)
D6	GPIO 12	Relay CH 4 (Mode 4 Direct)
D3	GPIO 0	Pemicu AP Darurat (Tahan ke GND selama 3 detik)

Catatan: Jangan menghubungkan pin D3 ke GND saat proses booting atau upload firmware.

🛠️ Pengaturan Arduino IDE

1. Board: LOLIN(WEMOS) D1 R2 & mini (Paket board esp8266 v3.1.2).
2. CPU Frequency: 160 MHz
3. Flash Size: 4MB (FS:2MB OTA:~1019KB) (Wajib memiliki ruang FS untuk LittleFS).
4. IwIP Variant: v2 Lower Memory
5. Erase Flash: Pilih All Flash Contents saat upload pertama kali, lalu Only Sketch untuk update berikutnya.
6. Library Wajib:
	• ArduinoJson (v6.21.5 atau v7.x)
	• PubSubClient (v2.8+)

📱 Cara Build APK Android via GitHub Actions

1. Upload seluruh struktur folder di atas ke repository GitHub Anda.
2. Buka tab Actions pada halaman repository GitHub.
3. Workflow Build Android APK (Capacitor) akan berjalan otomatis setiap ada perubahan pada folder www/, assets/, atau file konfigurasi APK (dan mengabaikan perubahan pada folder firmware/).
4. Setelah status berubah menjadi hijau (centang), klik workflow tersebut dan unduh file SmartRelay-Pro-v2.1-Debug-APK pada bagian Artifacts.

🚀 Langkah Konfigurasi Awal

1. Nyalakan Wemos D1 Mini yang sudah diisi firmware SmartRelay_Pro_v2.1.ino.
2. Hubungkan WiFi HP ke hotspot SmartRelay_AP_XXXX (Password: 12345678).
3. Buka aplikasi Smart Relay Pro di Android (atau akses http://192.168.4.1).
4. Ketuk ikon gerigi (⚙) di pojok kanan atas untuk:
	• Memilih Mode Hardware I2C sesuai modul yang terpasang.
	• Mengisi Host, Port (WSS 8084 / TLS 8883), Username, dan Password broker EMQX Cloud.
	• Mengisi SSID & Password WiFi rumah agar ESP8266 terhubung ke internet.
