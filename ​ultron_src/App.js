import React, { useEffect, useState, useRef } from 'react';
import {
  SafeAreaView,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  StatusBar,
  NativeModules,
  DeviceEventEmitter,
  PermissionsAndroid,
  Platform,
  Alert,
} from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import Voice from '@react-native-voice/voice';
import Tts from 'react-native-tts';
import SQLite from 'react-native-sqlite-storage';
import EncryptedStorage from 'react-native-encrypted-storage';
import RNFS from 'react-native-fs';
import { initLlama } from 'llama.rn';

const { UltronSystem } = NativeModules;

SQLite.enablePromise(true);

const MODEL_FILENAME = 'ultron-local-model.gguf';
const LOCAL_MODEL_PATH = `${RNFS.DocumentDirectoryPath}/${MODEL_FILENAME}`;
// İstəyə bağlı birbaşa GGUF linki (boş saxlansa, yerli fayl yoxlanılır)
const GGUF_DOWNLOAD_URL = '';

export default function App() {
  const [isOnline, setIsOnline] = useState(true);
  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [inputText, setInputText] = useState('');
  const [statusLabel, setStatusLabel] = useState('HAZIRDIR');
  const [modelReady, setModelReady] = useState(false);
  const [pendingAction, setPendingAction] = useState(null);
  const [messages, setMessages] = useState([
    {
      id: 'init-1',
      sender: 'ULTRON',
      text: 'Salam, cənab. ULTRON sistemi aktivdir. Əmrinizi gözləyirəm.',
    },
  ]);

  const dbRef = useRef(null);
  const llamaContextRef = useRef(null);
  const scrollViewRef = useRef(null);

  useEffect(() => {
    bootstrapSystem();

    const netUnsub = NetInfo.addEventListener((state) => {
      const online = Boolean(state.isConnected && state.isInternetReachable !== false);
      setIsOnline(online);
    });

    Voice.onSpeechStart = () => setIsListening(true);
    Voice.onSpeechEnd = () => setIsListening(false);
    Voice.onSpeechError = () => {
      setIsListening(false);
      setStatusLabel('SƏS TANINMADI');
    };
    Voice.onSpeechResults = (event) => {
      const spoken = event?.value?.[0];
      if (spoken) {
        setInputText(spoken);
        handleUserCommand(spoken);
      }
    };

    const nativeSub = DeviceEventEmitter.addListener('UltronSystemEvent', (event) => {
      if (event?.message) {
        appendMessage('SYSTEM', event.message);
      }
    });

    return () => {
      netUnsub();
      Voice.destroy().catch(() => {});
      nativeSub.remove();
      if (llamaContextRef.current?.release) {
        llamaContextRef.current.release().catch(() => {});
      }
    };
  }, []);

  const bootstrapSystem = async () => {
    try {
      Tts.setDefaultLanguage('az-AZ').catch(() => {});
      Tts.setDefaultRate(0.5);

      await requestBasicPermissions();
      await initDatabase();
      await prepareLocalModel();
    } catch (err) {
      appendMessage('SYSTEM', `Başlanğıc xətası: ${err.message}`);
    }
  };

  const requestBasicPermissions = async () => {
    if (Platform.OS !== 'android') return;
    try {
      await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        PermissionsAndroid.PERMISSIONS.CALL_PHONE,
        PermissionsAndroid.PERMISSIONS.READ_CONTACTS,
      ]);
    } catch (_) {}
  };

  const initDatabase = async () => {
    const db = await SQLite.openDatabase({ name: 'ultron_memory.db', location: 'default' });
    dbRef.current = db;
    await db.executeSql(
      'CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY AUTOINCREMENT, role TEXT, content TEXT, created_at TEXT);'
    );
    await db.executeSql(
      'CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);'
    );
  };

  const saveHistory = async (role, content) => {
    if (!dbRef.current) return;
    try {
      await dbRef.current.executeSql(
        'INSERT INTO history (role, content, created_at) VALUES (?, ?, ?);',
        [role, content, new Date().toISOString()]
      );
    } catch (_) {}
  };

  const prepareLocalModel = async () => {
    try {
      const exists = await RNFS.exists(LOCAL_MODEL_PATH);
      if (!exists && GGUF_DOWNLOAD_URL) {
        setStatusLabel('MODEL YÜKLƏNİR...');
        const downloadRes = await RNFS.downloadFile({
          fromUrl: GGUF_DOWNLOAD_URL,
          toFile: LOCAL_MODEL_PATH,
        }).promise;
        if (downloadRes.statusCode !== 200) {
          setStatusLabel('OFLAYN MODEL YOXDUR');
          return;
        }
      }

      const stillExists = await RNFS.exists(LOCAL_MODEL_PATH);
      if (!stillExists) {
        setStatusLabel('BULUD / HAZIR');
        return;
      }

      setStatusLabel('GGUF YÜKLƏNİR...');
      const context = await initLlama({
        model: LOCAL_MODEL_PATH,
        use_mlock: false,
        n_ctx: 1024,
        n_gpu_layers: 0,
        n_threads: 4,
      });
      llamaContextRef.current = context;
      setModelReady(true);
      setStatusLabel('OFLAYN GGUF HAZIR');
    } catch (_) {
      setStatusLabel('BULUD / HAZIR');
    }
  };

  const appendMessage = (sender, text, speak = false) => {
    setMessages((prev) => [
      ...prev,
      { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, sender, text },
    ]);
    saveHistory(sender, text);
    if (speak && sender === 'ULTRON') {
      Tts.stop();
      Tts.speak(text);
    }
    setTimeout(() => {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }, 100);
  };

  const parseSystemIntent = (rawText) => {
    const lower = rawText.toLowerCase().trim();

    if (lower.includes('fənər') || lower.includes('flashlight')) {
      const turnOn = !lower.includes('söndür') && !lower.includes('bağla') && !lower.includes('off');
      return {
        type: 'FLASHLIGHT',
        enabled: turnOn,
        description: turnOn ? 'Fənərin yandırılması' : 'Fənərin söndürülməsi',
      };
    }

    if (lower.includes('wifi') || lower.includes('wi-fi')) {
      const turnOn = !lower.includes('söndür') && !lower.includes('bağla') && !lower.includes('off');
      return {
        type: 'WIFI_PANEL',
        enabled: turnOn,
        description: 'Wi-Fi panelinin açılması',
      };
    }

    if (lower.includes('əlçatanlıq') || lower.includes('accessibility')) {
      return {
        type: 'ACCESSIBILITY_SETTINGS',
        description: 'Android Əlçatanlıq ayarlarının açılması',
      };
    }

    const callMatch = lower.match(/(?:zəng et|yığ)\s+([+\d\s]+)/i);
    if (callMatch && callMatch[1]) {
      const phoneNumber = callMatch[1].replace(/\s+/g, '').trim();
      if (phoneNumber.length >= 3) {
        return {
          type: 'CALL_NUMBER',
          phoneNumber,
          description: `${phoneNumber} nömrəsinə zəng edilməsi`,
        };
      }
    }

    return null;
  };

  const executeAuthorizedSystemAction = async (action) => {
    try {
      if (!UltronSystem) {
        appendMessage('ULTRON', 'Cənab, yerli Android modulu aktiv deyil.', true);
        return;
      }

      if (action.type === 'FLASHLIGHT') {
        await UltronSystem.setFlashlight(action.enabled);
        appendMessage(
          'ULTRON',
          action.enabled ? 'Bəli, cənab. Fənər yandırıldı.' : 'Bəli, cənab. Fənər söndürüldü.',
          true
        );
      } else if (action.type === 'WIFI_PANEL') {
        await UltronSystem.openWifiSettings();
        appendMessage('ULTRON', 'Bəli, cənab. Wi-Fi ayarları açıldı.', true);
      } else if (action.type === 'ACCESSIBILITY_SETTINGS') {
        await UltronSystem.openAccessibilitySettings();
        appendMessage('ULTRON', 'Bəli, cənab. Əlçatanlıq ayarları açıldı.', true);
      } else if (action.type === 'CALL_NUMBER') {
        await UltronSystem.placeCall(action.phoneNumber);
        appendMessage('ULTRON', `Bəli, cənab. ${action.phoneNumber} nömrəsinə zəng başladıldı.`, true);
      }
    } catch (err) {
      appendMessage('ULTRON', `Cənab, əməliyyat icra olunmadı: ${err.message}`, true);
    }
  };

  const confirmPendingAction = async () => {
    if (!pendingAction) return;
    const actionToRun = pendingAction;
    setPendingAction(null);
    await executeAuthorizedSystemAction(actionToRun);
  };

  const cancelPendingAction = () => {
    setPendingAction(null);
    appendMessage('ULTRON', 'Anlaşıldı, cənab. Sistem əməliyyatı ləğv edildi.', true);
  };

  const askCloudFreeApi = async (prompt) => {
    const apiKey = await EncryptedStorage.getItem('ULTRON_FREE_API_KEY');
    const endpoint =
      (await EncryptedStorage.getItem('ULTRON_FREE_API_URL')) ||
      'https://api.groq.com/openai/v1/chat/completions';
    const model =
      (await EncryptedStorage.getItem('ULTRON_FREE_MODEL')) || 'llama-3.1-8b-instant';

    if (!apiKey) {
      return null;
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.4,
        messages: [
          {
            role: 'system',
            content:
              'Sən ULTRON adlı yüksək səviyyədə nəzakətli, rəsmi və peşəkar səsli asistansan. İstifadəçiyə daim "cənab" deyə müraciət et, qısa və dəqiq cavab ver.',
          },
          { role: 'user', content: prompt },
        ],
      }),
    });

    if (!response.ok) {
      throw new Error(`API status ${response.status}`);
    }

    const data = await response.json();
    return data?.choices?.[0]?.message?.content?.trim() || null;
  };

  const askLocalGguf = async (prompt) => {
    if (!llamaContextRef.current) {
      return null;
    }
    const result = await llamaContextRef.current.completion({
      prompt: `Sistem: Sən ULTRON-san, istifadəçiyə "cənab" deyə müraciət edən rəsmi və peşəkar asistansan. Qısa cavab ver.\nİstifadəçi: ${prompt}\nULTRON:`,
      n_predict: 160,
      temperature: 0.3,
      stop: ['İstifadəçi:', 'Sistem:'],
    });
    return result?.text?.trim() || null;
  };

  const handleUserCommand = async (textToProcess) => {
    const cleanText = (textToProcess ?? inputText).trim();
    if (!cleanText || isProcessing) return;

    setInputText('');
    appendMessage('USER', cleanText, false);
    setIsProcessing(true);
    setStatusLabel('DÜŞÜNÜR...');

    try {
      const sysAction = parseSystemIntent(cleanText);
      if (sysAction) {
        setPendingAction(sysAction);
        appendMessage(
          'ULTRON',
          `Cənab, "${sysAction.description}" əməliyyatı üçün icazənizi təsdiqləyin.`,
          true
        );
        return;
      }

      let reply = null;
      if (isOnline) {
        try {
          reply = await askCloudFreeApi(cleanText);
        } catch (_) {
          reply = null;
        }
      }

      if (!reply && modelReady) {
        reply = await askLocalGguf(cleanText);
      }

      if (!reply) {
        reply = isOnline
          ? 'Cənab, pulsuz API açarı hələ təyin edilməyib. Ayarlar düyməsindən API açarını əlavə edə və ya yerli GGUF model faylını yükləyə bilərsiniz.'
          : 'Cənab, internet bağlantısı yoxdur və yerli GGUF modeli aktiv deyil. Model faylını cihaz yaddaşına yerləşdirin.';
      }

      appendMessage('ULTRON', reply, true);
    } finally {
      setIsProcessing(false);
      setStatusLabel(modelReady ? 'OFLAYN GGUF HAZIR' : isOnline ? 'ONLAYN HAZIR' : 'OFLAYN');
    }
  };

  const toggleVoiceInput = async () => {
    try {
      if (isListening) {
        await Voice.stop();
        setIsListening(false);
      } else {
        setStatusLabel('DİNLƏYİR...');
        await Voice.start('az-AZ');
      }
    } catch (_) {
      setIsListening(false);
      Alert.alert('Xəta', 'Cənab, səsli daxiletmə başladılmadı.');
    }
  };

  const openApiKeyModal = () => {
    Alert.prompt
      ? Alert.prompt('API Açarı', 'Pulsuz API açarını daxil edin:', async (val) => {
          if (val) await EncryptedStorage.setItem('ULTRON_FREE_API_KEY', val.trim());
        })
      : Alert.alert(
          'API Konfiqurasiyası',
          'Cənab, təhlükəsiz yaddaşa test API açarı yazılsın?',
          [
            { text: 'Ləğv et', style: 'cancel' },
            {
              text: 'Yadda saxla',
              onPress: async () => {
                await EncryptedStorage.setItem('ULTRON_FREE_API_KEY', '');
                appendMessage('ULTRON', 'Cənab, təhlükəsiz yaddaş yeniləndi.', false);
              },
            },
          ]
        );
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle="light-content" backgroundColor="#090D16" />

      <View style={styles.header}>
        <View>
          <Text style={styles.brandTitle}>ULTRON</Text>
          <Text style={styles.statusText}>
            {statusLabel} • {isOnline ? 'ONLAYN' : 'OFLAYN'}
          </Text>
        </View>
        <TouchableOpacity style={styles.configBtn} onPress={openApiKeyModal}>
          <Text style={styles.configBtnText}>AÇAR</Text>
        </TouchableOpacity>
      </View>

      {pendingAction && (
        <View style={styles.authBox}>
          <Text style={styles.authTitle}>AVTORİZASİYA TƏLƏBİ — CƏNAB</Text>
          <Text style={styles.authDesc}>Əməliyyat: {pendingAction.description}</Text>
          <View style={styles.authRow}>
            <TouchableOpacity style={styles.approveBtn} onPress={confirmPendingAction}>
              <Text style={styles.btnText}>TƏSDİQLƏ</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.denyBtn} onPress={cancelPendingAction}>
              <Text style={styles.btnText}>İMTİNA ET</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      <ScrollView
        ref={scrollViewRef}
        style={styles.chatArea}
        contentContainerStyle={styles.chatContent}
      >
        {messages.map((msg) => (
          <View
            key={msg.id}
            style={[
              styles.bubble,
              msg.sender === 'USER' ? styles.userBubble : styles.ultronBubble,
            ]}
          >
            <Text style={styles.senderLabel}>{msg.sender}</Text>
            <Text style={styles.messageText}>{msg.text}</Text>
          </View>
        ))}
      </ScrollView>

      <View style={styles.inputBar}>
        <TouchableOpacity
          style={[styles.micBtn, isListening && styles.micActive]}
          onPress={toggleVoiceInput}
        >
          <Text style={styles.btnText}>{isListening ? 'SUS' : 'SƏS'}</Text>
        </TouchableOpacity>

        <TextInput
          style={styles.input}
          placeholder="Əmr yazın, cənab..."
          placeholderTextColor="#6B7A99"
          value={inputText}
          onChangeText={setInputText}
          onSubmitEditing={() => handleUserCommand()}
        />

        <TouchableOpacity style={styles.sendBtn} onPress={() => handleUserCommand()}>
          <Text style={styles.btnText}>GÖNDƏR</Text>
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#090D16' },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: '#1B2538',
    backgroundColor: '#0E1525',
  },
  brandTitle: { color: '#4EA8FF', fontSize: 20, fontWeight: '700', letterSpacing: 2 },
  statusText: { color: '#8FA2C7', fontSize: 12, marginTop: 2 },
  configBtn: {
    backgroundColor: '#17233B',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2B4270',
  },
  configBtnText: { color: '#DCE8FF', fontSize: 12, fontWeight: '600' },
  authBox: {
    margin: 12,
    padding: 14,
    borderRadius: 10,
    backgroundColor: '#1B1626',
    borderWidth: 1,
    borderColor: '#E09F3E',
  },
  authTitle: { color: '#F6BD60', fontSize: 12, fontWeight: '700', marginBottom: 4 },
  authDesc: { color: '#F3EFEA', fontSize: 14, marginBottom: 10 },
  authRow: { flexDirection: 'row', gap: 10 },
  approveBtn: {
    flex: 1,
    backgroundColor: '#1E7F4E',
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  denyBtn: {
    flex: 1,
    backgroundColor: '#8C2D2D',
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  chatArea: { flex: 1 },
  chatContent: { padding: 14, gap: 10 },
  bubble: { maxWidth: '85%', padding: 12, borderRadius: 12 },
  ultronBubble: {
    alignSelf: 'flex-start',
    backgroundColor: '#121C30',
    borderWidth: 1,
    borderColor: '#223354',
  },
  userBubble: { alignSelf: 'flex-end', backgroundColor: '#1D3B6E' },
  senderLabel: { color: '#8FA2C7', fontSize: 10, fontWeight: '700', marginBottom: 4 },
  messageText: { color: '#F2F6FF', fontSize: 15, lineHeight: 21 },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    gap: 8,
    borderTopWidth: 1,
    borderTopColor: '#1B2538',
    backgroundColor: '#0E1525',
  },
  micBtn: {
    backgroundColor: '#1B2C4A',
    paddingHorizontal: 12,
    paddingVertical: 12,
    borderRadius: 8,
  },
  micActive: { backgroundColor: '#B83333' },
  input: {
    flex: 1,
    backgroundColor: '#131D31',
    color: '#FFFFFF',
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#243554',
  },
  sendBtn: {
    backgroundColor: '#2563EB',
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 8,
  },
  btnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 12 },
});
