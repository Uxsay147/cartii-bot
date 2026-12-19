// setupServer.js - Module /setup-serveur (discord.js v14)
// Crée automatiquement les rôles, catégories et salons du serveur.

const {
  SlashCommandBuilder,
  PermissionFlagsBits: P,
  ChannelType,
  MessageFlags,
} = require('discord.js');

// IDs autorisés à lancer la commande
// Pour donner l'accès à quelqu'un : ajoute son ID ici, entre guillemets.
const ALLOWED_USER_IDS = [
  '993376344345956442',
  '690168116042268728',
  '698345714362875974',
  '757391603475152967',
  // 'ID_DE_LA_PERSONNE', // <- décommente et remplace par l'ID
];

// ───────── RÔLES ─────────
const ROLES = [
  { key: 'owner',  name: '👑 Owner',      color: 0xf1c40f, hoist: true, permissions: [P.Administrator] },
  { key: 'admin',  name: '🛡️ Admin',      color: 0xe74c3c, hoist: true, permissions: [P.Administrator] },
  { key: 'mod',    name: '🔨 Modérateur', color: 0x3498db, hoist: true,
    permissions: [P.KickMembers, P.BanMembers, P.ManageMessages, P.ModerateMembers, P.MuteMembers] },
  { key: 'vip',    name: '💎 VIP',        color: 0x9b59b6, hoist: true },
  { key: 'member', name: '✅ Membre',     color: 0x2ecc71 },
  { key: 'muted',  name: '🔇 Muted',      color: 0x7f8c8d },
];

// ───────── STRUCTURE ─────────
// access: 'public' | 'readonly' | 'staff' | 'vip'
// Le salon "vouch" contient le mot "vouch" pour que ton bot (!vouch / !avis) le retrouve.
const STRUCTURE = [
  {
    name: '📢・INFORMATIONS',
    channels: [
      { name: '📜・règlement',  type: 'text', access: 'readonly' },
      { name: '📣・annonces',   type: 'text', access: 'readonly' },
      { name: '🎁・giveaways',  type: 'text', access: 'readonly' },
      { name: '✅・vouch',      type: 'text', access: 'readonly' },
    ],
  },
  {
    name: '💬・COMMUNAUTÉ',
    channels: [
      { name: '👋・bienvenue',  type: 'text', access: 'readonly' },
      { name: '💬・général',    type: 'text', access: 'public' },
      { name: '📸・médias',     type: 'text', access: 'public' },
      { name: '🤖・commandes',  type: 'text', access: 'public' },
    ],
  },
  {
    name: '🎮・JEUX',
    channels: [
      { name: '🔢・chiffre-mystère', type: 'text', access: 'public' },
      { name: '🪙・coins',           type: 'text', access: 'public' },
    ],
  },
  {
    name: '🎫・SUPPORT',
    channels: [
      { name: '🎫・ouvrir-un-ticket', type: 'text', access: 'readonly' },
      { name: '💰・prix',             type: 'text', access: 'readonly' },
    ],
  },
  {
    name: 'Boosters',
    channels: [
      { name: '【💎】boosters',           type: 'text', access: 'booster' },
      { name: '【💎】announcement',       type: 'text', access: 'booster-readonly' },
      { name: '【💎】suggestion-boosters', type: 'text', access: 'booster' },
      { name: '【💎】opti',               type: 'text', access: 'booster-readonly' },
      { name: '【💎】opti-strafe',        type: 'text', access: 'booster-readonly' },
      { name: '【💎】opti-gta',           type: 'text', access: 'booster-readonly' },
      { name: '【💎】opti-nvidia',        type: 'text', access: 'booster-readonly' },
      { name: '【💎】citizen',            type: 'text', access: 'booster-readonly' },
      { name: '【💎】replace',            type: 'text', access: 'booster-readonly' },
      { name: '【💎】soundpistol',        type: 'text', access: 'booster-readonly' },
      { name: '【💎】reshade',            type: 'text', access: 'booster-readonly' },
    ],
  },
  {
    name: 'FiveM Stuff',
    channels: [
      { name: '【📁】citizen',     type: 'text', access: 'readonly' },
      { name: '【📁】replace',     type: 'text', access: 'readonly' },
      { name: '【📁】soundpistol', type: 'text', access: 'readonly' },
      { name: '【📁】reshade',     type: 'text', access: 'readonly' },
      { name: '【📁】bundle',      type: 'text', access: 'readonly' },
      { name: '【📁】tracer',      type: 'text', access: 'readonly' },
      { name: '【📁】mods',        type: 'text', access: 'readonly' },
      { name: '【📁】layer',       type: 'text', access: 'readonly' },
      { name: '【📁】others',      type: 'text', access: 'readonly' },
      { name: '【📁】f8-settings', type: 'text', access: 'readonly' },
      { name: '【📁】bloodfx',     type: 'text', access: 'readonly' },
    ],
  },
  {
    name: '💎・VIP',
    channels: [
      { name: '💎・vip-chat',  type: 'text',  access: 'vip' },
      { name: '💎・vip-vocal', type: 'voice', access: 'vip' },
    ],
  },
  {
    name: '🔊・VOCAUX',
    channels: [
      { name: '🔊・Vocal 1', type: 'voice', access: 'public' },
      { name: '🔊・Vocal 2', type: 'voice', access: 'public' },
      { name: '🎧・Musique', type: 'voice', access: 'public' },
    ],
  },
  {
    name: '🛠️・STAFF',
    channels: [
      { name: '🛠️・staff-chat',  type: 'text',  access: 'staff' },
      { name: '📋・logs',        type: 'text',  access: 'staff' },
      { name: '🔒・staff-vocal', type: 'voice', access: 'staff' },
    ],
  },
];

// ───────── COMMANDE ─────────
// NB : pas de .setDefaultMemberPermissions(P.Administrator) ici, sinon Discord cache
// la commande aux non-admins. La sécurité est assurée par ALLOWED_USER_IDS.
const data = new SlashCommandBuilder()
  .setName('setup-serveur')
  .setDescription('Crée automatiquement les rôles, catégories et salons du serveur')
  .setDefaultMemberPermissions(null)
  .addBooleanOption((o) =>
    o
      .setName('reset')
      .setDescription('⚠️ Supprime TOUS les salons existants avant de recréer')
      .setRequired(false)
  );

function buildOverwrites(guild, access, roles) {
  const everyone = guild.roles.everyone.id;
  const staffAllow = [roles.owner, roles.admin, roles.mod].map((r) => ({
    id: r.id,
    allow: [P.ViewChannel, P.SendMessages, P.Connect, P.Speak],
  }));
  const muted = {
    id: roles.muted.id,
    deny: [P.SendMessages, P.AddReactions, P.Speak],
  };

  switch (access) {
    case 'readonly':
      return [{ id: everyone, deny: [P.SendMessages, P.AddReactions] }, ...staffAllow];
    case 'staff':
      return [{ id: everyone, deny: [P.ViewChannel] }, ...staffAllow];
    case 'vip':
      return [
        { id: everyone, deny: [P.ViewChannel] },
        { id: roles.vip.id, allow: [P.ViewChannel, P.SendMessages, P.Connect, P.Speak] },
        ...staffAllow,
      ];
    case 'booster': // visible + écriture pour les boosters
      return [
        { id: everyone, deny: [P.ViewChannel] },
        { id: roles.booster.id, allow: [P.ViewChannel, P.SendMessages, P.ReadMessageHistory] },
        ...staffAllow,
      ];
    case 'booster-readonly': // visible pour les boosters, mais lecture seule
      return [
        { id: everyone, deny: [P.ViewChannel] },
        {
          id: roles.booster.id,
          allow: [P.ViewChannel, P.ReadMessageHistory],
          deny: [P.SendMessages, P.AddReactions],
        },
        ...staffAllow,
      ];
    default: // public
      return [muted];
  }
}

async function execute(interaction) {
  if (!ALLOWED_USER_IDS.includes(interaction.user.id)) {
    return interaction.reply({
      content: "❌ Tu n'as pas la permission d'utiliser cette commande.",
      flags: MessageFlags.Ephemeral,
    });
  }

  const guild = interaction.guild;
  const reset = interaction.options.getBoolean('reset') ?? false;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    // 1) Reset optionnel
    if (reset) {
      const channels = await guild.channels.fetch();
      for (const ch of channels.values()) {
        if (!ch || ch.id === interaction.channelId) continue; // garde le salon actuel pour la réponse
        await ch.delete().catch(() => {});
      }
    }

    // 2) Rôles
    const roles = {};
    for (const r of ROLES) {
      roles[r.key] = await guild.roles.create({
        name: r.name,
        color: r.color,
        hoist: r.hoist ?? false,
        permissions: r.permissions ?? [],
        reason: 'Setup serveur',
      });
    }

    // Rôle Booster : utilise le rôle officiel Discord s'il existe (créé quand quelqu'un booste),
    // sinon en crée un normal que tu pourras donner à la main.
    roles.booster =
      guild.roles.premiumSubscriberRole ??
      (await guild.roles.create({
        name: '💎 Booster',
        color: 0xf47fff,
        hoist: true,
        reason: 'Setup serveur',
      }));

    // 3) Catégories + salons
    for (const cat of STRUCTURE) {
      const category = await guild.channels.create({
        name: cat.name,
        type: ChannelType.GuildCategory,
      });

      for (const ch of cat.channels) {
        await guild.channels.create({
          name: ch.name,
          type: ch.type === 'voice' ? ChannelType.GuildVoice : ChannelType.GuildText,
          parent: category.id,
          permissionOverwrites: buildOverwrites(guild, ch.access, roles),
        });
      }
    }

    await interaction.editReply(
      '✅ Serveur configuré ! Pense à te donner le rôle **👑 Owner** et à remonter le rôle du bot tout en haut.'
    );
  } catch (err) {
    console.error(err);
    await interaction.editReply(
      `❌ Erreur : ${err.message}\nVérifie que le bot a les permissions **Gérer les rôles** et **Gérer les salons**, et que son rôle est assez haut.`
    );
  }
}

module.exports = { data, execute };
