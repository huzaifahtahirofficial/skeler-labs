window.SKELER_CONFIG = {
  /* Live Go API on Render. Use http://localhost:8080 when running locally.  */
  apiBase: "https://skeler-labs-api-skully.onrender.com",

  /* Separate Vercel deployment for the organization console. Leave empty until
     that project and its domain are live; once set, the University and
     Corporate launchers here hand off to it automatically.                 */
  enterpriseBase: "",

  /* Shows the "Demo catalog" chip and powers copy that mentions demo data.
     Set to false once the seeded labs have been replaced with real ones.     */
  demo: true,

  /* Plan prices are stored in PKR. USD is display-only: divide by this rate
     and round down to a whole dollar, never up.                                */
  usdRate: 280,

  /* Bank transfer details for international (USD) payments.                   */
  bankTransfer: {
    accountNumber: "089120241296",
    iban: "PK17MSHQ000008912",
    swift: "MSHQPKKK",
  },

  /* Memberships are granted manually by an administrator. Purchase enquiries
     go to WhatsApp; the number is stored in international format without a
     leading plus so it can be dropped straight into a wa.me link. */
  whatsapp: "923292244004",
  whatsappDisplay: "+92 329 2244004",
};
