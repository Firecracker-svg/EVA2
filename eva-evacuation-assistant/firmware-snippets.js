window.EVA_FIRMWARE = {
  uno: `// E.V.A - Arduino Uno: Flame Detection + Manual Buzzer + Automated Speaker Trigger
// Connect via USB to Chrome/Edge Web Serial (9600 baud)
const int FLAME_DO_PIN = 2;     // Flame sensor digital out (LOW when flame detected)
const int FLAME_AO_PIN = A0;    // Flame sensor analog out
const int MANUAL_BTN_PIN = 3;   // Manual alarm push button (to GND)
const int BUZZER_PIN = 8;       // Active buzzer / relay
const int VOICE_TRIG_PIN = 9;   // Trigger pin for DFPlayer / ISD1820 speaker module

bool webManualBuzzer = false;
bool webRemoteEmergency = false;
unsigned long lastSend = 0;

void setup() {
  Serial.begin(9600);
  pinMode(FLAME_DO_PIN, INPUT);
  pinMode(MANUAL_BTN_PIN, INPUT_PULLUP);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(VOICE_TRIG_PIN, OUTPUT);
  digitalWrite(BUZZER_PIN, LOW);
  digitalWrite(VOICE_TRIG_PIN, LOW);
}

void loop() {
  // Read commands from E.V.A Dashboard over USB Serial
  if (Serial.available()) {
    String cmd = Serial.readStringUntil('\\n');
    cmd.trim();
    if (cmd == "BUZZER:ON") webManualBuzzer = true;
    else if (cmd == "BUZZER:OFF") webManualBuzzer = false;
    else if (cmd == "ALARM:ON") webRemoteEmergency = true;
    else if (cmd == "ALARM:CLEAR") { webManualBuzzer = false; webRemoteEmergency = false; }
  }

  bool flameDigital = (digitalRead(FLAME_DO_PIN) == LOW);
  int flameAnalog = analogRead(FLAME_AO_PIN);
  bool flameDetected = flameDigital || (flameAnalog > 600);
  bool physicalBtn = (digitalRead(MANUAL_BTN_PIN) == LOW);

  bool soundBuzzer = flameDetected || physicalBtn || webManualBuzzer || webRemoteEmergency;
  digitalWrite(BUZZER_PIN, soundBuzzer ? HIGH : LOW);
  digitalWrite(VOICE_TRIG_PIN, (flameDetected || webRemoteEmergency) ? HIGH : LOW);

  if (millis() - lastSend > 500) {
    lastSend = millis();
    Serial.print("{\\"board\\":\\"uno\\",\\"flame\\":");
    Serial.print(flameDetected ? "true" : "false");
    Serial.print(",\\"analog\\":");
    Serial.print(flameAnalog);
    Serial.print(",\\"manualBuzzer\\":");
    Serial.print(physicalBtn ? "true" : "false");
    Serial.println("}");
  }
}`,

  esp: `// E.V.A - ESP32 Wi-Fi Module: 4x Room IR Counters + 2x MFRC522 RFID (Safe Assembly Area)
#include <WiFi.h>
#include <WebServer.h>
#include <SPI.h>
#include <MFRC522.h>

const char* ssid = "YOUR_WIFI_SSID";
const char* password = "YOUR_WIFI_PASSWORD";

// 4x IR Sensor pins for Office Rooms 1, 2, 3, 4
const int IR_PINS[4] = {32, 33, 34, 35};
int roomCounts[4] = {0, 0, 0, 0};
bool lastIrState[4] = {HIGH, HIGH, HIGH, HIGH};

// 2x RFID MFRC522 Readers at Safe Assembly Area
#define SS_1 5
#define RST_1 22
#define SS_2 15
#define RST_2 21
MFRC522 rfid1(SS_1, RST_1);
MFRC522 rfid2(SS_2, RST_2);

String lastRfidUid = "";
int lastReader = 0;
WebServer server(80);

String readUid(MFRC522 &reader) {
  if (!reader.PICC_IsNewCardPresent() || !reader.PICC_ReadCardSerial()) return "";
  String uid = "";
  for (byte i = 0; i < reader.uid.size; i++) {
    if (reader.uid.uidByte[i] < 0x10) uid += "0";
    uid += String(reader.uid.uidByte[i], HEX);
    if (i < reader.uid.size - 1) uid += ":";
  }
  uid.toUpperCase();
  reader.PICC_HaltA();
  reader.PCD_StopCrypto1();
  return uid;
}

void handleStatus() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  String json = "{";
  json += "\\"board\\":\\"esp32\\",";
  json += "\\"rssi\\":" + String(WiFi.RSSI()) + ",";
  json += "\\"rooms\\":[" + String(roomCounts[0]) + "," + String(roomCounts[1]) + "," + String(roomCounts[2]) + "," + String(roomCounts[3]) + "],";
  json += "\\"lastRfid\\":\\"" + lastRfidUid + "\\",";
  json += "\\"lastReader\\":" + String(lastReader);
  json += "}";
  server.send(200, "application/json", json);
}

void setup() {
  Serial.begin(115200);
  for (int i = 0; i < 4; i++) pinMode(IR_PINS[i], INPUT);
  SPI.begin();
  rfid1.PCD_Init();
  rfid2.PCD_Init();

  WiFi.begin(ssid, password);
  while (WiFi.status() != WL_CONNECTED) delay(300);
  Serial.println(WiFi.localIP());

  server.on("/status", handleStatus);
  server.begin();
}

void loop() {
  server.handleClient();

  for (int i = 0; i < 4; i++) {
    bool state = digitalRead(IR_PINS[i]);
    if (lastIrState[i] == HIGH && state == LOW) {
      roomCounts[i]++;
      delay(250); // debounce IR beam break
    }
    lastIrState[i] = state;
  }

  String u1 = readUid(rfid1);
  if (u1 != "") { lastRfidUid = u1; lastReader = 1; }

  String u2 = readUid(rfid2);
  if (u2 != "") { lastRfidUid = u2; lastReader = 2; }
}`,

  nano: `// E.V.A - Arduino Nano: Earthquake / Seismic Detection Node
// Uses SW-420 vibration sensor on D2 + analog level on A0
const int VIB_DO_PIN = 2;
const int VIB_AO_PIN = A0;
const int LED_PIN = 13;

unsigned long lastSend = 0;

void setup() {
  Serial.begin(9600);
  pinMode(VIB_DO_PIN, INPUT);
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  int vibDigital = digitalRead(VIB_DO_PIN);
  int vibAnalog = analogRead(VIB_AO_PIN);
  float gForce = 0.02 + (vibAnalog / 1023.0) * 2.5;
  bool quakeDetected = (vibDigital == HIGH) || (gForce >= 0.85);

  digitalWrite(LED_PIN, quakeDetected ? HIGH : LOW);

  if (millis() - lastSend > 350) {
    lastSend = millis();
    Serial.print("{\\"board\\":\\"nano\\",\\"quake\\":");
    Serial.print(quakeDetected ? "true" : "false");
    Serial.print(",\\"gForce\\":");
    Serial.print(gForce, 2);
    Serial.println("}");
  }
}`
};
