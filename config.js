/* Stundo – Konfiguration
   1) Firebase-Werte aus der Firebase-Konsole einfügen (Projekteinstellungen → Deine Apps → Web-App → Konfiguration)
   2) vapidPublicKey aus der ANLEITUNG einfügen
   Solange apiKey leer ist, läuft Stundo im Demo-Modus (Daten nur im Browser). */
window.STUNDO_CONFIG = {
  firebase: {
    apiKey: "",
    authDomain: "",
    projectId: "",
    storageBucket: "",
    messagingSenderId: "",
    appId: ""
  },
  vapidPublicKey: "BK3mPOMlI7JdT_iWefkwtPj3VdvMHyURaaJBVpQLcWzxPg7FXTfDR5UUWZZ5j-VhtxQvOPMxjBgSn0iTaOT84jA"
};
