/*
 * ============================================================================
 * SMART RELAY ESP8266 (WEMOS D1 MINI) - PRO v2.1 FINAL
 * ============================================================================
 * Fitur Lengkap:
 * 1. 6 Mode Hardware Fleksibel (/hwmode.json):
 *    - 0   : AUTO (4CH Direct jika tanpa I2C, atau 8CH PCF8574 jika I2C 0x20-0x27 ada)
 *    - 4   : 4CH Direct Pin (D1, D2, D5, D6 - Tanpa I2C)
 *    - 8   : 8CH PCF8574 Full Relay (I2C P0-P7)
 *    - 84  : 4CH PCF8574 Combo (Relay P0-P3 + Saklar Dinding P4-P7, debounce 60ms, Flip)
 *    - 16  : 16CH PCF8575 Full Relay (I2C P00-P17)
 *    - 168 : 8CH PCF8575 Combo (Relay P00-P07 + Saklar Dinding P10-P17, debounce 60ms, Flip)
 * 2. LittleFS Persistence:
 *    - /schedules.json (hingga 100 jadwal presisi HH:MM:SS WIB, aktif/nonaktif)
 *    - /wifi.json, /mqtt.json, /state.json, /pinmodes.json, /hwmode.json
 * 3. Pemulihan Listrik Padam:
 *    - Last State Restore langsung saat boot
 *    - Schedule Catch-Up otomatis begitu waktu NTP / HP sinkron
 * 4. Hardware Timer Mandiri: Pulse (detik) & Auto-OFF (menit)
 * 5. Waktu WIB (UTC+7): NTP + endpoint /synctime?epoch=... (offline/AP HP sync)
 * 6. Smart Dual WiFi (WIFI_AP_STA - Opsi B):
 *    - AP unik SmartRelay_AP_XXXX (pass: 12345678, IP 192.168.4.1) & mDNS smartrelay-xxxx.local
 *    - AP aktif saat boot / WiFi putus >15 detik, otomatis mati 5 detik setelah STA terhubung
 *    - Pemicu AP darurat: tahan pin D3 (GPIO 0) ke GND 3 detik
 *    - Auto-reconnect WiFi tiap 30 detik
 * 7. EMQX Cloud MQTT TLS port 8883 (LWT online/offline, buffer 8192)
 * ============================================================================
 */

#include <Arduino.h>
#include <ESP8266WiFi.h>
#include <ESP8266WebServer.h>
#include <ESP8266mDNS.h>
#include <WiFiClientSecure.h>
#include <PubSubClient.h>
#include <LittleFS.h>
#include <Wire.h>
#include <ArduinoJson.h>
#include <time.h>

// ============================================================================
// KONFIGURASI PIN & KONSTANTA
// ============================================================================
#define PIN_AP_TRIGGER D3  // GPIO 0 (ditahan ke GND 3 detik untuk paksa AP darurat)
#define PIN_SDA        D2  // GPIO 4
#define PIN_SCL        D1  // GPIO 5

const uint8_t DIRECT_PINS[4] = { D1, D2, D5, D6 }; // Mode 4 & Mode 0 (tanpa I2C)

#define MAX_CHANNELS   16
#define MAX_SCHEDULES  100
#define UTC_OFFSET_SEC (7 * 3600) // WIB (UTC+7)

// ============================================================================
// STRUKTUR DATA
// ============================================================================
struct ScheduleItem {
  uint32_t id;
  uint8_t ch;
  uint8_t h;
  uint8_t m;
  uint8_t s;
  uint8_t act;   // 1 = ON, 0 = OFF
  uint8_t days;  // Bitmask: bit0=Min(1), bit1=Sen(2), ..., bit6=Sab(64)
  uint8_t en;    // 1 = Aktif, 0 = Nonaktif
};

// ============================================================================
// VARIABEL GLOBAL
// ============================================================================
ESP8266WebServer server(80);
WiFiClientSecure espSecureClient;
PubSubClient mqtt(espSecureClient);

String chipSuffix = "";
String apSsid = "";
String mdnsName = "";

// Konfigurasi tersimpan
int hwMode = 0;                 // 0, 4, 8, 84, 16, 168
int activeChannels = 4;         // 4, 8, atau 16
uint8_t i2cAddr = 0x20;         // Alamat I2C terdeteksi (0x20 - 0x27)
bool i2cFound = false;

String wifiSsid = "";
String wifiPass = "";

String mqttHost = "";
uint16_t mqttPort = 8883;
String mqttUser = "";
String mqttPass = "";
String mqttTopic = "smartrelay/default";

uint8_t relayState[MAX_CHANNELS] = {0};
uint8_t pinLogic[MAX_CHANNELS]   = {0}; // 0 = Active LOW (ON LOW), 1 = Active HIGH (ON HIGH)
String  chNames[MAX_CHANNELS];

// Timer mandiri (sisa detik countdown; 0 = tidak aktif)
uint32_t timerRemainSec[MAX_CHANNELS] = {0};

// Jadwal (hingga 100)
ScheduleItem schedules[MAX_SCHEDULES];
int scheduleCount = 0;

// Saklar fisik Combo (Debounce 60ms + State-Change Flip)
uint8_t lastStableSw = 0xFF;
uint8_t lastRawSw    = 0xFF;
unsigned long lastDebounceMs = 0;
bool swInitialized = false;

// Waktu & Catch-up
bool timeSynced = false;
bool catchUpDone = false;
long manualEpochOffset = 0;
uint32_t lastCheckedEpoch = 0;

// Manajemen WiFi AP_STA (Opsi B)
bool apActive = false;
unsigned long wifiLostSinceMs = 0;
unsigned long wifiConnectedAtMs = 0;
unsigned long lastWifiRetryMs = 0;
unsigned long lastMqttRetryMs = 0;
unsigned long apBtnPressStart = 0;
bool stateDirty = false;
unsigned long lastStateSaveMs = 0;

// ============================================================================
// PROTOTYPE FUNGSI
// ============================================================================
void applyHardwareOutputs();
void broadcastState();
void saveStateFile();
void saveSchedulesFile();
void savePinModesFile();
void saveHwModeFile();
void saveWifiFile();
void saveMqttFile();
void runScheduleCatchUp();

// ============================================================================
// UTILITAS WAKTU (NTP + MANUAL SYNC HP)
// ============================================================================
time_t getCurrentEpoch() {
  time_t nowSys = time(nullptr);
  if (nowSys > 1700000000) {
    return nowSys;
  }
  if (manualEpochOffset > 0) {
    return (millis() / 1000) + manualEpochOffset;
  }
  return 0;
}

void setManualEpoch(uint32_t epoch) {
  if (epoch < 1700000000) return;
  manualEpochOffset = (long)epoch - (long)(millis() / 1000);
  struct timeval tv;
  tv.tv_sec = epoch;
  tv.tv_usec = 0;
  settimeofday(&tv, nullptr);
  timeSynced = true;
  if (!catchUpDone) {
    runScheduleCatchUp();
  }
}

void getWibTm(time_t epoch, struct tm &outTm) {
  time_t wib = epoch + UTC_OFFSET_SEC;
  gmtime_r(&wib, &outTm);
}

// ============================================================================
// I2C & KONTROL HARDWARE (6 MODE)
// ============================================================================
uint8_t scanI2CAddress() {
  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(100000);
  for (uint8_t addr = 0x20; addr <= 0x27; addr++) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      return addr;
    }
  }
  return 0;
}

void setupHardwareMode() {
  swInitialized = false;
  lastStableSw = 0xFF;
  lastRawSw = 0xFF;

  // Mode 4 memakai D1 & D2 sebagai GPIO Relay langsung, I2C tidak diaktifkan
  if (hwMode == 4) {
    i2cFound = false;
    activeChannels = 4;
    for (int i = 0; i < 4; i++) {
      pinMode(DIRECT_PINS[i], OUTPUT);
    }
    applyHardwareOutputs();
    return;
  }

  // Mode lain (0, 8, 84, 16, 168) mengecek I2C pada D2(SDA) & D1(SCL)
  uint8_t found = scanI2CAddress();
  if (found != 0) {
    i2cAddr = found;
    i2cFound = true;
  } else {
    i2cFound = false;
    i2cAddr = 0x20;
  }

  if (hwMode == 0) {
    if (i2cFound) {
      activeChannels = 8;
    } else {
      activeChannels = 4;
      for (int i = 0; i < 4; i++) {
        pinMode(DIRECT_PINS[i], OUTPUT);
      }
    }
  } else if (hwMode == 8) {
    activeChannels = 8;
  } else if (hwMode == 84) {
    activeChannels = 4;
  } else if (hwMode == 16) {
    activeChannels = 16;
  } else if (hwMode == 168) {
    activeChannels = 8;
  } else {
    hwMode = 0;
    activeChannels = i2cFound ? 8 : 4;
  }

  applyHardwareOutputs();
}

void writePCF8574(uint8_t data) {
  Wire.beginTransmission(i2cAddr);
  Wire.write(data);
  Wire.endTransmission();
}

uint8_t readPCF8574() {
  Wire.requestFrom(i2cAddr, (uint8_t)1);
  if (Wire.available()) return Wire.read();
  return 0xFF;
}

void writePCF8575(uint16_t data) {
  Wire.beginTransmission(i2cAddr);
  Wire.write((uint8_t)(data & 0xFF));        // Port 0 (P00-P07)
  Wire.write((uint8_t)((data >> 8) & 0xFF)); // Port 1 (P10-P17)
  Wire.endTransmission();
}

uint16_t readPCF8575() {
  Wire.requestFrom(i2cAddr, (uint8_t)2);
  if (Wire.available() >= 2) {
    uint8_t lowB = Wire.read();
    uint8_t highB = Wire.read();
    return ((uint16_t)highB << 8) | lowB;
  }
  return 0xFFFF;
}

bool getPhysicalPinLevel(int ch) {
  // pinLogic[ch] == 0 -> Active LOW (ON = LOW/0, OFF = HIGH/1)
  // pinLogic[ch] == 1 -> Active HIGH (ON = HIGH/1, OFF = LOW/0)
  bool on = (relayState[ch] == 1);
  return (pinLogic[ch] == 0) ? !on : on;
}

void applyHardwareOutputs() {
  if (hwMode == 4 || (hwMode == 0 && !i2cFound)) {
    for (int i = 0; i < 4; i++) {
      digitalWrite(DIRECT_PINS[i], getPhysicalPinLevel(i) ? HIGH : LOW);
    }
    return;
  }

  if (hwMode == 8 || (hwMode == 0 && i2cFound)) {
    uint8_t outByte = 0;
    for (int i = 0; i < 8; i++) {
      if (getPhysicalPinLevel(i)) outByte |= (1 << i);
    }
    writePCF8574(outByte);
    return;
  }

  if (hwMode == 84) {
    // P0-P3 = Relay, P4-P7 = Input Saklar (bit 1 = quasi-bidirectional input pull-up)
    uint8_t outByte = 0xF0;
    for (int i = 0; i < 4; i++) {
      if (getPhysicalPinLevel(i)) outByte |= (1 << i);
    }
    writePCF8574(outByte);
    return;
  }

  if (hwMode == 16) {
    uint16_t outWord = 0;
    for (int i = 0; i < 16; i++) {
      if (getPhysicalPinLevel(i)) outWord |= (1 << i);
    }
    writePCF8575(outWord);
    return;
  }

  if (hwMode == 168) {
    // P00-P07 = Relay, P10-P17 = Input Saklar (high byte 0xFF = input pull-up)
    uint16_t outWord = 0xFF00;
    for (int i = 0; i < 8; i++) {
      if (getPhysicalPinLevel(i)) outWord |= (1 << i);
    }
    writePCF8575(outWord);
    return;
  }
}

void setRelayState(int ch, uint8_t state, bool triggerBroadcast = true) {
  if (ch < 0 || ch >= MAX_CHANNELS) return;
  uint8_t norm = state ? 1 : 0;
  if (relayState[ch] != norm) {
    relayState[ch] = norm;
    stateDirty = true;
  }
  applyHardwareOutputs();
  if (triggerBroadcast) {
    broadcastState();
  }
}

// ============================================================================
// PEMBACAAN SAKLAR FISIK COMBO (DEBOUNCE 60ms + STATE-CHANGE FLIP)
// ============================================================================
void pollComboSwitches() {
  if (hwMode != 84 && hwMode != 168) return;
  if (!i2cFound) return;

  uint8_t rawBits = 0xFF;
  int swCount = 0;

  if (hwMode == 84) {
    uint8_t portVal = readPCF8574();
    rawBits = (portVal >> 4) & 0x0F; // P4-P7
    swCount = 4;
  } else if (hwMode == 168) {
    uint16_t portVal = readPCF8575();
    rawBits = (uint8_t)((portVal >> 8) & 0xFF); // P10-P17
    swCount = 8;
  }

  if (!swInitialized) {
    lastRawSw = rawBits;
    lastStableSw = rawBits;
    swInitialized = true;
    return;
  }

  if (rawBits != lastRawSw) {
    lastRawSw = rawBits;
    lastDebounceMs = millis();
  }

  if ((millis() - lastDebounceMs) >= 60) {
    if (rawBits != lastStableSw) {
      uint8_t diff = rawBits ^ lastStableSw;
      lastStableSw = rawBits;

      bool anyChanged = false;
      for (int i = 0; i < swCount; i++) {
        if (diff & (1 << i)) {
          // State-Change Flip: membalik status relay setiap saklar berubah posisi
          relayState[i] = relayState[i] ? 0 : 1;
          timerRemainSec[i] = 0;
          stateDirty = true;
          anyChanged = true;
        }
      }
      if (anyChanged) {
        applyHardwareOutputs();
        broadcastState();
      }
    }
  }
}

// ============================================================================
// PENYIMPANAN LITTLEFS
// ============================================================================
void loadAllConfigs() {
  for (int i = 0; i < MAX_CHANNELS; i++) {
    chNames[i] = "Relay " + String(i + 1);
    pinLogic[i] = 0;
    relayState[i] = 0;
  }

  // 1. /hwmode.json
  if (LittleFS.exists("/hwmode.json")) {
    File f = LittleFS.open("/hwmode.json", "r");
    if (f) {
      StaticJsonDocument<128> doc;
      if (!deserializeJson(doc, f)) {
        hwMode = doc["mode"] | 0;
      }
      f.close();
    }
  }

  // 2. /pinmodes.json (logika pin + nama channel)
  if (LittleFS.exists("/pinmodes.json")) {
    File f = LittleFS.open("/pinmodes.json", "r");
    if (f) {
      DynamicJsonDocument doc(2048);
      if (!deserializeJson(doc, f)) {
        JsonArray modes = doc["modes"];
        JsonArray names = doc["names"];
        for (int i = 0; i < MAX_CHANNELS; i++) {
          if (i < (int)modes.size()) pinLogic[i] = modes[i] | 0;
          if (i < (int)names.size() && names[i].as<String>().length() > 0) {
            chNames[i] = names[i].as<String>();
          }
        }
      }
      f.close();
    }
  }

  // 3. /state.json (Last State Restore)
  if (LittleFS.exists("/state.json")) {
    File f = LittleFS.open("/state.json", "r");
    if (f) {
      StaticJsonDocument<512> doc;
      if (!deserializeJson(doc, f)) {
        JsonArray arr = doc["relays"];
        for (int i = 0; i < MAX_CHANNELS && i < (int)arr.size(); i++) {
          relayState[i] = (arr[i] | 0) ? 1 : 0;
        }
      }
      f.close();
    }
  }

  // 4. /wifi.json
  if (LittleFS.exists("/wifi.json")) {
    File f = LittleFS.open("/wifi.json", "r");
    if (f) {
      StaticJsonDocument<256> doc;
      if (!deserializeJson(doc, f)) {
        wifiSsid = doc["ssid"] | "";
        wifiPass = doc["pass"] | "";
      }
      f.close();
    }
  }

  // 5. /mqtt.json
  if (LittleFS.exists("/mqtt.json")) {
    File f = LittleFS.open("/mqtt.json", "r");
    if (f) {
      StaticJsonDocument<512> doc;
      if (!deserializeJson(doc, f)) {
        mqttHost  = doc["host"]  | "";
        mqttPort  = doc["port"]  | 8883;
        mqttUser  = doc["user"]  | "";
        mqttPass  = doc["pass"]  | "";
        mqttTopic = doc["topic"] | ("smartrelay/" + chipSuffix);
      }
      f.close();
    }
  } else {
    mqttTopic = "smartrelay/" + chipSuffix;
  }

  // 6. /schedules.json (100 jadwal)
  if (LittleFS.exists("/schedules.json")) {
    File f = LittleFS.open("/schedules.json", "r");
    if (f) {
      DynamicJsonDocument doc(12288);
      if (!deserializeJson(doc, f)) {
        JsonArray arr = doc.as<JsonArray>();
        scheduleCount = 0;
        for (JsonObject obj : arr) {
          if (scheduleCount >= MAX_SCHEDULES) break;
          schedules[scheduleCount].id   = obj["id"]   | (uint32_t)(scheduleCount + 1);
          schedules[scheduleCount].ch   = obj["ch"]   | 0;
          schedules[scheduleCount].h    = obj["h"]    | 0;
          schedules[scheduleCount].m    = obj["m"]    | 0;
          schedules[scheduleCount].s    = obj["s"]    | 0;
          schedules[scheduleCount].act  = obj["act"]  | 0;
          schedules[scheduleCount].days = obj["days"] | 127;
          schedules[scheduleCount].en   = obj["en"]   | 1;
          scheduleCount++;
        }
      }
      f.close();
    }
  }
}

void saveHwModeFile() {
  File f = LittleFS.open("/hwmode.json", "w");
  if (!f) return;
  StaticJsonDocument<128> doc;
  doc["mode"] = hwMode;
  serializeJson(doc, f);
  f.close();
}

void savePinModesFile() {
  File f = LittleFS.open("/pinmodes.json", "w");
  if (!f) return;
  DynamicJsonDocument doc(2048);
  JsonArray modes = doc.createNestedArray("modes");
  JsonArray names = doc.createNestedArray("names");
  for (int i = 0; i < MAX_CHANNELS; i++) {
    modes.add(pinLogic[i]);
    names.add(chNames[i]);
  }
  serializeJson(doc, f);
  f.close();
}

void saveStateFile() {
  File f = LittleFS.open("/state.json", "w");
  if (!f) return;
  StaticJsonDocument<512> doc;
  JsonArray arr = doc.createNestedArray("relays");
  for (int i = 0; i < MAX_CHANNELS; i++) {
    arr.add(relayState[i]);
  }
  serializeJson(doc, f);
  f.close();
  stateDirty = false;
}

void saveWifiFile() {
  File f = LittleFS.open("/wifi.json", "w");
  if (!f) return;
  StaticJsonDocument<256> doc;
  doc["ssid"] = wifiSsid;
  doc["pass"] = wifiPass;
  serializeJson(doc, f);
  f.close();
}

void saveMqttFile() {
  File f = LittleFS.open("/mqtt.json", "w");
  if (!f) return;
  StaticJsonDocument<512> doc;
  doc["host"]  = mqttHost;
  doc["port"]  = mqttPort;
  doc["user"]  = mqttUser;
  doc["pass"]  = mqttPass;
  doc["topic"] = mqttTopic;
  serializeJson(doc, f);
  f.close();
}

void saveSchedulesFile() {
  File f = LittleFS.open("/schedules.json", "w");
  if (!f) return;
  DynamicJsonDocument doc(12288);
  JsonArray arr = doc.to<JsonArray>();
  for (int i = 0; i < scheduleCount; i++) {
    JsonObject obj = arr.createNestedObject();
    obj["id"]   = schedules[i].id;
    obj["ch"]   = schedules[i].ch;
    obj["h"]    = schedules[i].h;
    obj["m"]    = schedules[i].m;
    obj["s"]    = schedules[i].s;
    obj["act"]  = schedules[i].act;
    obj["days"] = schedules[i].days;
    obj["en"]   = schedules[i].en;
  }
  serializeJson(doc, f);
  f.close();
}

// ============================================================================
// PENJADWALAN & SCHEDULE CATCH-UP SETELAH LISTRIK PADAM
// ============================================================================
void runScheduleCatchUp() {
  time_t nowEp = getCurrentEpoch();
  if (nowEp < 1700000000 || scheduleCount == 0) return;

  struct tm tNow;
  getWibTm(nowEp, tNow);
  uint8_t todayBit = (1 << tNow.tm_wday); // 0=Minggu .. 6=Sabtu
  uint32_t nowSecOfDay = tNow.tm_hour * 3600 + tNow.tm_min * 60 + tNow.tm_sec;

  int bestSec[MAX_CHANNELS];
  int bestAct[MAX_CHANNELS];
  for (int c = 0; c < MAX_CHANNELS; c++) {
    bestSec[c] = -1;
    bestAct[c] = -1;
  }

  for (int i = 0; i < scheduleCount; i++) {
    if (!schedules[i].en) continue;
    if (!(schedules[i].days & todayBit)) continue;
    uint8_t ch = schedules[i].ch;
    if (ch >= MAX_CHANNELS) continue;

    int schedSec = schedules[i].h * 3600 + schedules[i].m * 60 + schedules[i].s;
    if (schedSec <= (int)nowSecOfDay && schedSec >= bestSec[ch]) {
      bestSec[ch] = schedSec;
      bestAct[ch] = schedules[i].act;
    }
  }

  bool changed = false;
  for (int c = 0; c < MAX_CHANNELS; c++) {
    if (bestAct[c] != -1 && relayState[c] != (uint8_t)bestAct[c]) {
      relayState[c] = (uint8_t)bestAct[c];
      stateDirty = true;
      changed = true;
    }
  }

  catchUpDone = true;
  if (changed) {
    applyHardwareOutputs();
    broadcastState();
  }
}

void tickSecondEngine() {
  // 1. Update Hardware Timer (Pulse & Auto-OFF)
  bool timerChanged = false;
  for (int i = 0; i < MAX_CHANNELS; i++) {
    if (timerRemainSec[i] > 0) {
      timerRemainSec[i]--;
      if (timerRemainSec[i] == 0) {
        relayState[i] = 0;
        stateDirty = true;
        timerChanged = true;
      }
    }
  }
  if (timerChanged) {
    applyHardwareOutputs();
    broadcastState();
  }

  // 2. Cek Sinkronisasi NTP & Jalankan Catch-Up sekali setelah waktu valid
  time_t nowEp = getCurrentEpoch();
  if (nowEp > 1700000000) {
    timeSynced = true;
    if (!catchUpDone) {
      runScheduleCatchUp();
    }
  }

  // 3. Cek Eksekusi Jadwal Presisi Detik (HH:MM:SS)
  if (!timeSynced || scheduleCount == 0) return;
  if ((uint32_t)nowEp == lastCheckedEpoch) return;
  lastCheckedEpoch = (uint32_t)nowEp;

  struct tm tNow;
  getWibTm(nowEp, tNow);
  uint8_t todayBit = (1 << tNow.tm_wday);

  bool schedFired = false;
  for (int i = 0; i < scheduleCount; i++) {
    if (!schedules[i].en) continue;
    if (!(schedules[i].days & todayBit)) continue;
    if (schedules[i].h == tNow.tm_hour &&
        schedules[i].m == tNow.tm_min &&
        schedules[i].s == tNow.tm_sec) {
      uint8_t ch = schedules[i].ch;
      if (ch < MAX_CHANNELS) {
        relayState[ch] = schedules[i].act ? 1 : 0;
        timerRemainSec[ch] = 0;
        stateDirty = true;
        schedFired = true;
      }
    }
  }

  if (schedFired) {
    applyHardwareOutputs();
    broadcastState();
  }
}

// ============================================================================
// SERIALISASI JSON STATE & SCHEDULES
// ============================================================================
String buildStateJson() {
  DynamicJsonDocument doc(2048);
  doc["hwmode"]   = hwMode;
  doc["channels"] = activeChannels;
  doc["i2c"]      = i2cFound;
  doc["epoch"]    = (uint32_t)getCurrentEpoch();
  doc["mdns"]     = mdnsName + ".local";

  JsonArray rArr = doc.createNestedArray("relays");
  JsonArray tArr = doc.createNestedArray("timers");
  JsonArray pArr = doc.createNestedArray("pinmodes");
  JsonArray nArr = doc.createNestedArray("names");

  for (int i = 0; i < MAX_CHANNELS; i++) {
    rArr.add(relayState[i]);
    tArr.add(timerRemainSec[i]);
    pArr.add(pinLogic[i]);
    nArr.add(chNames[i]);
  }

  String out;
  serializeJson(doc, out);
  return out;
}

String buildSchedulesJson() {
  DynamicJsonDocument doc(12288);
  JsonArray arr = doc.to<JsonArray>();
  for (int i = 0; i < scheduleCount; i++) {
    JsonObject obj = arr.createNestedObject();
    obj["id"]   = schedules[i].id;
    obj["ch"]   = schedules[i].ch;
    obj["h"]    = schedules[i].h;
    obj["m"]    = schedules[i].m;
    obj["s"]    = schedules[i].s;
    obj["act"]  = schedules[i].act;
    obj["days"] = schedules[i].days;
    obj["en"]   = schedules[i].en;
  }
  String out;
  serializeJson(doc, out);
  return out;
}

void broadcastState() {
  if (mqtt.connected()) {
    String payload = buildStateJson();
    mqtt.publish((mqttTopic + "/state").c_str(), payload.c_str(), true);
  }
}

void broadcastSchedules() {
  if (mqtt.connected()) {
    String payload = buildSchedulesJson();
    mqtt.publish((mqttTopic + "/schedules").c_str(), payload.c_str(), true);
  }
}

// ============================================================================
// SMART DUAL WIFI (WIFI_AP_STA - OPSI B) & TOMBOL AP DARURAT D3
// ============================================================================
void startEmergencyAP() {
  if (apActive) return;
  WiFi.mode(WIFI_AP_STA);
  WiFi.softAPConfig(IPAddress(192, 168, 4, 1), IPAddress(192, 168, 4, 1), IPAddress(255, 255, 255, 0));
  WiFi.softAP(apSsid.c_str(), "12345678");
  apActive = true;
}

void stopEmergencyAP() {
  if (!apActive) return;
  WiFi.softAPdisconnect(true);
  WiFi.mode(WIFI_STA);
  apActive = false;
}

void initWiFiAndMDNS() {
  WiFi.mode(WIFI_AP_STA);
  startEmergencyAP();

  if (wifiSsid.length() > 0) {
    WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());
  }

  if (MDNS.begin(mdnsName.c_str())) {
    MDNS.addService("http", "tcp", 80);
  }
}

void manageWiFiAndAP() {
  // 1. Cek tombol fisik D3 (GPIO 0) ditahan ke GND selama 3 detik
  if (digitalRead(PIN_AP_TRIGGER) == LOW) {
    if (apBtnPressStart == 0) {
      apBtnPressStart = millis();
    } else if (millis() - apBtnPressStart >= 3000) {
      startEmergencyAP();
      wifiConnectedAtMs = 0;
      apBtnPressStart = 0;
    }
  } else {
    apBtnPressStart = 0;
  }

  // 2. Logika Opsi B: AP mati 5 detik setelah STA terhubung, hidup lagi jika putus >15 detik
  if (WiFi.status() == WL_CONNECTED) {
    wifiLostSinceMs = 0;
    if (wifiConnectedAtMs == 0) {
      wifiConnectedAtMs = millis();
      MDNS.begin(mdnsName.c_str());
    }
    if (apActive && (millis() - wifiConnectedAtMs >= 5000)) {
      stopEmergencyAP();
    }
  } else {
    wifiConnectedAtMs = 0;
    if (wifiLostSinceMs == 0) {
      wifiLostSinceMs = millis();
    }
    if (!apActive && (millis() - wifiLostSinceMs >= 15000)) {
      startEmergencyAP();
    }
    // Auto-reconnect tiap 30 detik jika SSID tersimpan
    if (wifiSsid.length() > 0 && (millis() - lastWifiRetryMs >= 30000)) {
      lastWifiRetryMs = millis();
      WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());
    }
  }
}

// ============================================================================
// MQTT EMQX CLOUD TLS (PORT 8883, BUFFER 8192, LWT)
// ============================================================================
void handleCommandJson(JsonDocument &doc) {
  String cmd = doc["cmd"] | "";

  if (cmd == "get_state") {
    broadcastState();
  } else if (cmd == "get_schedules") {
    broadcastSchedules();
  } else if (cmd == "set") {
    int ch = doc["ch"] | -1;
    int st = doc["state"] | 0;
    if (ch >= 0 && ch < MAX_CHANNELS) {
      timerRemainSec[ch] = 0;
      setRelayState(ch, st, true);
    }
  } else if (cmd == "pulse") {
    int ch = doc["ch"] | -1;
    uint32_t sec = doc["sec"] | 0;
    if (ch >= 0 && ch < MAX_CHANNELS && sec > 0) {
      timerRemainSec[ch] = sec;
      setRelayState(ch, 1, true);
    }
  } else if (cmd == "autooff") {
    int ch = doc["ch"] | -1;
    uint32_t minVal = doc["min"] | 0;
    if (ch >= 0 && ch < MAX_CHANNELS && minVal > 0) {
      timerRemainSec[ch] = minVal * 60;
      setRelayState(ch, 1, true);
    }
  } else if (cmd == "pinmode") {
    int ch = doc["ch"] | -1;
    if (ch >= 0 && ch < MAX_CHANNELS) {
      pinLogic[ch] = (doc["mode"] | 0) ? 1 : 0;
      if (doc.containsKey("name")) {
        chNames[ch] = doc["name"].as<String>();
      }
      savePinModesFile();
      applyHardwareOutputs();
      broadcastState();
    }
  } else if (cmd == "hwmode") {
    hwMode = doc["mode"] | 0;
    saveHwModeFile();
    setupHardwareMode();
    broadcastState();
  } else if (cmd == "synctime") {
    uint32_t ep = doc["epoch"] | 0;
    setManualEpoch(ep);
    broadcastState();
  } else if (cmd == "add_sched") {
    JsonObject sObj = doc["sched"];
    if (!sObj.isNull() && scheduleCount < MAX_SCHEDULES) {
      ScheduleItem item;
      item.id   = sObj["id"]   | (uint32_t)millis();
      item.ch   = sObj["ch"]   | 0;
      item.h    = sObj["h"]    | 0;
      item.m    = sObj["m"]    | 0;
      item.s    = sObj["s"]    | 0;
      item.act  = sObj["act"]  | 0;
      item.days = sObj["days"] | 127;
      item.en   = sObj["en"]   | 1;
      schedules[scheduleCount++] = item;
      saveSchedulesFile();
      broadcastSchedules();
    }
  } else if (cmd == "toggle_sched") {
    uint32_t id = doc["id"] | 0;
    uint8_t en = (doc["en"] | 1) ? 1 : 0;
    for (int i = 0; i < scheduleCount; i++) {
      if (schedules[i].id == id) {
        schedules[i].en = en;
        break;
      }
    }
    saveSchedulesFile();
    broadcastSchedules();
  } else if (cmd == "del_sched") {
    uint32_t id = doc["id"] | 0;
    for (int i = 0; i < scheduleCount; i++) {
      if (schedules[i].id == id) {
        for (int j = i; j < scheduleCount - 1; j++) {
          schedules[j] = schedules[j + 1];
        }
        scheduleCount--;
        break;
      }
    }
    saveSchedulesFile();
    broadcastSchedules();
  } else if (cmd == "set_mqtt") {
    mqttHost  = doc["host"]  | mqttHost;
    mqttPort  = doc["port"]  | 8883;
    mqttUser  = doc["user"]  | mqttUser;
    mqttPass  = doc["pass"]  | mqttPass;
    mqttTopic = doc["topic"] | mqttTopic;
    saveMqttFile();
    mqtt.disconnect();
  } else if (cmd == "set_wifi") {
    wifiSsid = doc["ssid"] | "";
    wifiPass = doc["pass"] | "";
    saveWifiFile();
    if (wifiSsid.length() > 0) {
      WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());
    }
  }
}

void mqttCallback(char* topic, byte* payload, unsigned int length) {
  DynamicJsonDocument doc(2048);
  DeserializationError err = deserializeJson(doc, payload, length);
  if (!err) {
    handleCommandJson(doc);
  }
}

void manageMQTT() {
  if (WiFi.status() != WL_CONNECTED || mqttHost.length() == 0) return;

  if (!mqtt.connected()) {
    if (millis() - lastMqttRetryMs < 5000) return;
    lastMqttRetryMs = millis();

    espSecureClient.setInsecure();
    mqtt.setServer(mqttHost.c_str(), mqttPort);
    mqtt.setCallback(mqttCallback);

    String clientId = "esp_sr_" + chipSuffix + "_" + String(random(1000, 9999));
    String lwtTopic = mqttTopic + "/status";

    if (mqtt.connect(clientId.c_str(), mqttUser.c_str(), mqttPass.c_str(), lwtTopic.c_str(), 1, true, "offline")) {
      mqtt.publish(lwtTopic.c_str(), "online", true);
      mqtt.subscribe((mqttTopic + "/cmd").c_str());
      broadcastState();
      broadcastSchedules();
    }
  } else {
    mqtt.loop();
  }
}

// ============================================================================
// HTTP REST API ENDPOINTS (LOKAL & MODE AP 192.168.4.1)
// ============================================================================
void sendCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "*");
}

void handleOptions() {
  sendCorsHeaders();
  server.send(204);
}

void handleHttpStatus() {
  sendCorsHeaders();
  server.send(200, "application/json", buildStateJson());
}

void handleHttpRelay() {
  sendCorsHeaders();
  int ch = server.arg("ch").toInt();
  int st = server.arg("state").toInt();
  if (ch >= 0 && ch < MAX_CHANNELS) {
    timerRemainSec[ch] = 0;
    setRelayState(ch, st, true);
  }
  server.send(200, "application/json", buildStateJson());
}

void handleHttpTimer() {
  sendCorsHeaders();
  int ch = server.arg("ch").toInt();
  String type = server.arg("type");
  uint32_t val = server.arg("val").toInt();
  if (ch >= 0 && ch < MAX_CHANNELS && val > 0) {
    timerRemainSec[ch] = (type == "pulse") ? val : (val * 60);
    setRelayState(ch, 1, true);
  }
  server.send(200, "application/json", buildStateJson());
}

void handleHttpPinMode() {
  sendCorsHeaders();
  int ch = server.arg("ch").toInt();
  int mode = server.arg("mode").toInt();
  if (ch >= 0 && ch < MAX_CHANNELS) {
    pinLogic[ch] = mode ? 1 : 0;
    if (server.hasArg("name") && server.arg("name").length() > 0) {
      chNames[ch] = server.arg("name");
    }
    savePinModesFile();
    applyHardwareOutputs();
    broadcastState();
  }
  server.send(200, "application/json", buildStateJson());
}

void handleHttpHwMode() {
  sendCorsHeaders();
  if (server.hasArg("mode")) {
    hwMode = server.arg("mode").toInt();
    saveHwModeFile();
    setupHardwareMode();
    broadcastState();
  }
  server.send(200, "application/json", buildStateJson());
}

void handleHttpSyncTime() {
  sendCorsHeaders();
  if (server.hasArg("epoch")) {
    uint32_t ep = strtoul(server.arg("epoch").c_str(), nullptr, 10);
    setManualEpoch(ep);
    broadcastState();
  }
  server.send(200, "application/json", buildStateJson());
}

void handleHttpSchedulesList() {
  sendCorsHeaders();
  server.send(200, "application/json", buildSchedulesJson());
}

void handleHttpScheduleAdd() {
  sendCorsHeaders();
  if (scheduleCount < MAX_SCHEDULES) {
    ScheduleItem item;
    item.id   = server.hasArg("id") ? strtoul(server.arg("id").c_str(), nullptr, 10) : (uint32_t)millis();
    item.ch   = server.arg("ch").toInt();
    item.h    = server.arg("h").toInt();
    item.m    = server.arg("m").toInt();
    item.s    = server.hasArg("s") ? server.arg("s").toInt() : 0;
    item.act  = server.arg("act").toInt() ? 1 : 0;
    item.days = server.hasArg("days") ? server.arg("days").toInt() : 127;
    item.en   = server.hasArg("en") ? server.arg("en").toInt() : 1;
    schedules[scheduleCount++] = item;
    saveSchedulesFile();
    broadcastSchedules();
  }
  server.send(200, "application/json", buildSchedulesJson());
}

void handleHttpScheduleToggle() {
  sendCorsHeaders();
  uint32_t id = strtoul(server.arg("id").c_str(), nullptr, 10);
  uint8_t en = server.arg("en").toInt() ? 1 : 0;
  for (int i = 0; i < scheduleCount; i++) {
    if (schedules[i].id == id) {
      schedules[i].en = en;
      break;
    }
  }
  saveSchedulesFile();
  broadcastSchedules();
  server.send(200, "application/json", buildSchedulesJson());
}

void handleHttpScheduleDel() {
  sendCorsHeaders();
  uint32_t id = strtoul(server.arg("id").c_str(), nullptr, 10);
  for (int i = 0; i < scheduleCount; i++) {
    if (schedules[i].id == id) {
      for (int j = i; j < scheduleCount - 1; j++) {
        schedules[j] = schedules[j + 1];
      }
      scheduleCount--;
      break;
    }
  }
  saveSchedulesFile();
  broadcastSchedules();
  server.send(200, "application/json", buildSchedulesJson());
}

void handleHttpMqtt() {
  sendCorsHeaders();
  if (server.hasArg("host"))  mqttHost  = server.arg("host");
  if (server.hasArg("port"))  mqttPort  = server.arg("port").toInt();
  if (server.hasArg("user"))  mqttUser  = server.arg("user");
  if (server.hasArg("pass"))  mqttPass  = server.arg("pass");
  if (server.hasArg("topic")) mqttTopic = server.arg("topic");
  saveMqttFile();
  mqtt.disconnect();
  server.send(200, "application/json", "{\"ok\":true}");
}

void handleHttpWifi() {
  sendCorsHeaders();
  if (server.hasArg("ssid")) {
    wifiSsid = server.arg("ssid");
    wifiPass = server.arg("pass");
    saveWifiFile();
    server.send(200, "application/json", "{\"ok\":true}");
    delay(300);
    WiFi.begin(wifiSsid.c_str(), wifiPass.c_str());
  } else {
    server.send(400, "application/json", "{\"ok\":false}");
  }
}

void setupWebServer() {
  server.onNotFound([]() {
    if (server.method() == HTTP_OPTIONS) {
      handleOptions();
    } else {
      sendCorsHeaders();
      server.send(404, "text/plain", "Not Found");
    }
  });

  server.on("/status",          HTTP_GET, handleHttpStatus);
  server.on("/relay",           HTTP_GET, handleHttpRelay);
  server.on("/timer",           HTTP_GET, handleHttpTimer);
  server.on("/pinmode",         HTTP_GET, handleHttpPinMode);
  server.on("/hwmode",          HTTP_GET, handleHttpHwMode);
  server.on("/synctime",        HTTP_GET, handleHttpSyncTime);
  server.on("/schedules",       HTTP_GET, handleHttpSchedulesList);
  server.on("/schedule/add",    HTTP_GET, handleHttpScheduleAdd);
  server.on("/schedule/toggle", HTTP_GET, handleHttpScheduleToggle);
  server.on("/schedule/del",    HTTP_GET, handleHttpScheduleDel);
  server.on("/mqtt",            HTTP_GET, handleHttpMqtt);
  server.on("/wifi",            HTTP_GET, handleHttpWifi);

  server.begin();
}

// ============================================================================
// SETUP & LOOP UTAMA
// ============================================================================
unsigned long lastSecondTickMs = 0;

void setup() {
  Serial.begin(115200);
  pinMode(PIN_AP_TRIGGER, INPUT_PULLUP);

  // Buat identitas unik dari Chip ID
  uint32_t chipId = ESP.getChipId();
  char buf[8];
  snprintf(buf, sizeof(buf), "%04X", (uint16_t)(chipId & 0xFFFF));
  chipSuffix = String(buf);
  chipSuffix.toLowerCase();

  String upperSuffix = chipSuffix;
  upperSuffix.toUpperCase();
  apSsid   = "SmartRelay_AP_" + upperSuffix;
  mdnsName = "smartrelay-" + chipSuffix;

  if (!LittleFS.begin()) {
    LittleFS.format();
    LittleFS.begin();
  }

  // Muat konfigurasi & pulihkan status terakhir relay (Last State Restore)
  loadAllConfigs();
  setupHardwareMode();

  // Konfigurasi NTP (UTC; offset WIB +7 dihitung pada getWibTm)
  configTime(0, 0, "pool.ntp.org", "id.pool.ntp.org", "google.com");

  // Buffer MQTT 8192 byte sesuai spesifikasi
  mqtt.setBufferSize(8192);

  initWiFiAndMDNS();
  setupWebServer();

  Serial.println("\n[SmartRelay Pro v2.1] Siap!");
  Serial.println("AP SSID  : " + apSsid);
  Serial.println("mDNS     : http://" + mdnsName + ".local");
  Serial.println("Topic    : " + mqttTopic);
}

void loop() {
  server.handleClient();
  MDNS.update();
  manageWiFiAndAP();
  manageMQTT();
  pollComboSwitches();

  // Tick tiap 1 detik untuk Hardware Timer & Jadwal Presisi Detik
  if (millis() - lastSecondTickMs >= 1000) {
    lastSecondTickMs += 1000;
    tickSecondEngine();
  }

  // Simpan state ke LittleFS dengan jeda 1.5 detik agar flash awet
  if (stateDirty && (millis() - lastStateSaveMs >= 1500)) {
    lastStateSaveMs = millis();
    saveStateFile();
  }
}
