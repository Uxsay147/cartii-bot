// moderation.js - Modération, anti-spam et anti-raid (discord.js v14)
//
// Branchement dans index.js :
//   const moderation = require('./moderation');
//   moderation.init(client);                      // après la création du client
//   ...moderation.commands                        // dans la liste slashCommands
//   if (await moderation.handleInteraction(interaction)) return;   // dans interactionCreate
//
// Intents requis : Guilds, GuildMessages, MessageContent, GuildMembers
// (active "Server Members Intent" dans le Developer Portal > Bot)

const {
  EmbedBuilder,
  SlashCommandBuilder,
  PermissionFlagsBits: P,
  MessageFlags,
  ChannelType,
} = require('discord.js');
const fs = require('fs');
const path = require('path');

// ═══════════════════════════ CONFIG ═══════════════════════════
const CONFIG = {
  // Salons trouvés grâce à un mot de leur nom (compatible avec /setup-serveur)
  logsKeyword: 'logs',
  welcomeKeyword: 'bienvenue',
  autoRoleName: '✅ Membre', // rôle donné à l'arrivée ('' pour désactiver)
  logEdits: true, // log des messages modifiés

  // Jamais sanctionnés par l'automod (en plus du staff : Gérer les messages / Admin)
  immuneUserIds: ['757391603475152967', '993376344345956442', '690168116042268728'],

  // Anti-spam : X messages en Y secondes
  spam: { maxMessages: 5, perSeconds: 6, timeoutMinutes: 10 },
  // Même message répété
  duplicate: { max: 3, perSeconds: 30, timeoutMinutes: 5 },
  // Mentions en masse (utilisateurs + rôles dans un seul message)
  mentions: { max: 5, timeoutMinutes: 10 },
  // Majuscules abusives (le message est supprimé, sans avertissement)
  caps: { enabled: true, minLetters: 12, ratio: 0.7 },

  blockInvites: true, // invitations vers d'autres serveurs Discord
  blockScamLinks: true, // faux nitro, faux liens Steam, etc.
  blockAllLinks: false, // true = tous les liens interdits sauf allowedDomains
  allowedDomains: [
    'youtube.com', 'youtu.be', 'tenor.com', 'giphy.com', 'imgur.com',
    'discord.com', 'cdn.discordapp.com', 'media.discordapp.net',
  ],

  // Mots interdits (mots entiers, sans tenir compte des accents/majuscules). Complète à ta guise.
  badWords: ['nigger', 'nigga', 'pédé', 'enculé', 'fdp', 'ntm', 'salope', 'pute', 'connard'],

  // Paliers d'avertissements (cumulés : automod + /warn)
  warnEscalation: [
    { at: 3, action: 'timeout', minutes: 60 },
    { at: 5, action: 'kick' },
    { at: 7, action: 'ban' },
  ],

  // Anti-raid : trop d'arrivées en peu de temps = kick de tous les nouveaux
  antiRaid: { enabled: true, joins: 8, perSeconds: 10 },
  // Kick automatique des comptes trop récents (0 pour désactiver)
  minAccountAgeDays: 3,
};
// ══════════════════════════════════════════════════════════════

const INVITE_RE = /(discord\.gg|discord(app)?\.com\/invite|discord\.me|dsc\.gg)\/[a-z0-9-]+/i;
const LINK_RE = /https?:\/\/[^\s<>]+/gi;
const SCAM_RES = [
  /(free|gratuit|gift|cadeau).{0,25}nitro/i,
  /nitro.{0,25}(free|gratuit|gift|cadeau)/i,
  /discord-?gifts?\./i,
  /dlscord|discorcl|discrod\./i,
  /steamcomm?unnity|steamcommunlty|steamcommunity-/i,
];

const strip = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const badRegexes = CONFIG.badWords.map(
  (w) => new RegExp(`(^|[^a-z0-9])${escapeRegex(strip(w))}([^a-z0-9]|$)`)
);

// ───────── Avertissements (fichier JSON) ─────────
// ⚠️ Sur Render (offre gratuite), le disque est effacé à chaque redéploiement/redémarrage.
// L'historique complet reste dans ton salon de logs.
const WARN_FILE = path.join(__dirname, 'warns.json');
let warns = {};
try {
  warns = JSON.parse(fs.readFileSync(WARN_FILE, 'utf8'));
} catch {
  warns = {};
}
function saveWarns() {
  try {
    fs.writeFileSync(WARN_FILE, JSON.stringify(warns, null, 2));
  } catch (err) {
    console.error('Impossible de sauvegarder warns.json', err.message);
  }
}
function addWarn(guildId, userId, reason, by) {
  const key = `${guildId}:${userId}`;
  warns[key] = warns[key] || [];
  warns[key].push({ reason, by, at: Date.now() });
  saveWarns();
  return warns[key].length;
}
const getWarns = (guildId, userId) => warns[`${guildId}:${userId}`] || [];

// ───────── Utilitaires ─────────
const history = new Map(); // guildId:userId -> [{ t, text, id, channelId }]
const botDeleted = new Set(); // messages supprimés par le bot (pour ne pas les logger deux fois)
const lockedChannels = new Set();
const joinLog = new Map(); // guildId -> [{ t, member }]

function isStaff(member) {
  return (
    member.permissions.has(P.Administrator) ||
    member.permissions.has(P.ManageMessages) ||
    member.permissions.has(P.ModerateMembers)
  );
}
const isImmune = (member) => CONFIG.immuneUserIds.includes(member.id) || isStaff(member);

function findLogsChannel(guild) {
  return guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildText && c.name.includes(CONFIG.logsKeyword)
  );
}
async function log(guild, embed) {
  const ch = findLogsChannel(guild);
  if (ch) await ch.send({ embeds: [embed] }).catch(() => {});
}
const logEmbed = (title, color, desc) =>
  new EmbedBuilder().setTitle(title).setColor(color).setDescription(desc).setTimestamp();

const cut = (s, n = 500) => (s && s.length > n ? s.slice(0, n) + '…' : s || '*(vide)*');
const reply = (i, content) => i.reply({ content, flags: MessageFlags.Ephemeral });

function need(i, perm) {
  if (i.memberPermissions?.has(perm)) return true;
  reply(i, "❌ Tu n'as pas la permission d'utiliser cette commande.");
  return false;
}

// ───────── Sanctions par paliers ─────────
async function escalate(member, count) {
  const rule = CONFIG.warnEscalation.find((r) => r.at === count);
  if (!rule) return null;
  const reason = `Palier de ${count} avertissements atteint`;
  try {
    if (rule.action === 'timeout') {
      await member.timeout(rule.minutes * 60_000, reason);
      return `⏳ Mute de ${rule.minutes} min (palier ${count} warns)`;
    }
    if (rule.action === 'kick') {
      await member.kick(reason);
      return `👢 Expulsé (palier ${count} warns)`;
    }
    if (rule.action === 'ban') {
      await member.ban({ reason });
      return `🔨 Banni (palier ${count} warns)`;
    }
  } catch {
    return `⚠️ Palier de ${count} warns atteint, mais sanction impossible (permissions ou hiérarchie des rôles)`;
  }
  return null;
}

// ───────── Automod ─────────
async function violation(message, reason, { warn = true, timeoutMin = 0, bulk = null } = {}) {
  const { guild, member, author, channel } = message;
  const original = message.content;

  if (bulk) {
    const ids = bulk.filter((m) => m.channelId === channel.id).map((m) => m.id);
    ids.forEach((id) => {
      botDeleted.add(id);
      setTimeout(() => botDeleted.delete(id), 15_000);
    });
    await channel.bulkDelete(ids, true).catch(() => {});
    history.delete(`${guild.id}:${author.id}`);
  } else {
    botDeleted.add(message.id);
    setTimeout(() => botDeleted.delete(message.id), 15_000);
    await message.delete().catch(() => {});
  }

  channel
    .send(`⚠️ ${author}, ${reason}.`)
    .then((m) => setTimeout(() => m.delete().catch(() => {}), 6000))
    .catch(() => {});

  if (timeoutMin) {
    await member.timeout(timeoutMin * 60_000, `Automod : ${reason}`).catch(() => {});
  }

  let extra = '';
  let count = null;
  if (warn) {
    count = addWarn(guild.id, author.id, `Automod : ${reason}`, 'Automod');
    const action = await escalate(member, count);
    if (action) extra = `\n${action}`;
  }

  await log(
    guild,
    logEmbed(
      '🛡️ Automod',
      0xe67e22,
      `**Membre :** ${author} (${author.tag})\n` +
        `**Salon :** ${channel}\n` +
        `**Raison :** ${reason}\n` +
        (timeoutMin ? `**Mute :** ${timeoutMin} min\n` : '') +
        (count ? `**Avertissements :** ${count}\n` : '') +
        `**Message :** ${cut(original)}${extra}`
    )
  );
}

async function automod(message) {
  if (message.author.bot || !message.guild || !message.member) return;
  if (isImmune(message.member)) return;

  const content = message.content || '';
  const now = Date.now();
  const key = `${message.guild.id}:${message.author.id}`;
  const text = strip(content).trim();

  const hist = (history.get(key) || []).filter((m) => now - m.t < 60_000);
  hist.push({ t: now, text, id: message.id, channelId: message.channelId });
  history.set(key, hist);

  // 1) Invitations Discord
  if (CONFIG.blockInvites && INVITE_RE.test(content)) {
    return violation(message, 'les invitations Discord sont interdites');
  }

  // 2) Liens de scam
  if (CONFIG.blockScamLinks && SCAM_RES.some((r) => r.test(content))) {
    return violation(message, 'lien suspect détecté (scam)', { timeoutMin: 60 });
  }

  // 3) Tous les liens (optionnel)
  if (CONFIG.blockAllLinks) {
    const links = content.match(LINK_RE) || [];
    for (const link of links) {
      let host = '';
      try {
        host = new URL(link).hostname.replace(/^www\./, '');
      } catch {
        host = '';
      }
      const ok = CONFIG.allowedDomains.some((d) => host === d || host.endsWith('.' + d));
      if (!ok) return violation(message, "les liens ne sont pas autorisés ici");
    }
  }

  // 4) Mots interdits
  if (badRegexes.some((r) => r.test(text))) {
    return violation(message, 'langage interdit');
  }

  // 5) Mentions en masse
  const mentionCount = message.mentions.users.size + message.mentions.roles.size;
  if (mentionCount >= CONFIG.mentions.max) {
    return violation(message, 'trop de mentions dans un message', {
      timeoutMin: CONFIG.mentions.timeoutMinutes,
    });
  }

  // 6) Majuscules abusives
  if (CONFIG.caps.enabled) {
    const letters = content.replace(/[^a-zA-ZÀ-ÿ]/g, '');
    if (letters.length >= CONFIG.caps.minLetters) {
      const upper = letters.replace(/[^A-ZÀ-Þ]/g, '').length;
      if (upper / letters.length >= CONFIG.caps.ratio) {
        return violation(message, 'évite les majuscules abusives', { warn: false });
      }
    }
  }

  // 7) Spam (trop de messages d'affilée)
  const recent = hist.filter((m) => now - m.t < CONFIG.spam.perSeconds * 1000);
  if (recent.length >= CONFIG.spam.maxMessages) {
    return violation(message, 'stop le spam', {
      timeoutMin: CONFIG.spam.timeoutMinutes,
      bulk: recent,
    });
  }

  // 8) Même message répété (les simples nombres du jeu sont ignorés)
  if (text && !/^\d+$/.test(text)) {
    const same = hist.filter(
      (m) => now - m.t < CONFIG.duplicate.perSeconds * 1000 && m.text === text
    );
    if (same.length >= CONFIG.duplicate.max) {
      return violation(message, 'arrête de répéter le même message', {
        timeoutMin: CONFIG.duplicate.timeoutMinutes,
        bulk: same,
      });
    }
  }
}

// ───────── Arrivées : anti-raid, compte récent, bienvenue ─────────
async function handleJoin(member) {
  if (member.user.bot) return;
  const { guild } = member;

  // Compte trop récent
  if (CONFIG.minAccountAgeDays > 0) {
    const ageDays = (Date.now() - member.user.createdTimestamp) / 86_400_000;
    if (ageDays < CONFIG.minAccountAgeDays) {
      await member
        .send(
          `Ton compte Discord est trop récent pour rejoindre **${guild.name}** ` +
            `(minimum ${CONFIG.minAccountAgeDays} jours). Reviens plus tard !`
        )
        .catch(() => {});
      await member.kick('Compte trop récent').catch(() => {});
      return log(
        guild,
        logEmbed(
          '🆕 Compte trop récent',
          0xe67e22,
          `${member.user} (${member.user.tag}) a été expulsé : compte créé il y a ${ageDays.toFixed(1)} jour(s).`
        )
      );
    }
  }

  // Anti-raid
  if (CONFIG.antiRaid.enabled) {
    const now = Date.now();
    const list = (joinLog.get(guild.id) || []).filter(
      (j) => now - j.t < CONFIG.antiRaid.perSeconds * 1000
    );
    list.push({ t: now, member });
    joinLog.set(guild.id, list);

    if (list.length >= CONFIG.antiRaid.joins) {
      joinLog.set(guild.id, []);
      let kicked = 0;
      for (const j of list) {
        const ok = await j.member.kick('Anti-raid').then(() => true).catch(() => false);
        if (ok) kicked++;
      }
      return log(
        guild,
        logEmbed(
          '🚨 RAID DÉTECTÉ',
          0xe74c3c,
          `${list.length} arrivées en moins de ${CONFIG.antiRaid.perSeconds} secondes.\n` +
            `**${kicked}** membre(s) expulsé(s) automatiquement. Reste attentif !`
        )
      );
    }
  }

  // Rôle automatique
  if (CONFIG.autoRoleName) {
    const role = guild.roles.cache.find((r) => r.name === CONFIG.autoRoleName);
    if (role) await member.roles.add(role).catch(() => {});
  }

  // Message de bienvenue
  const welcome = guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildText && c.name.includes(CONFIG.welcomeKeyword)
  );
  if (welcome) {
    const embed = new EmbedBuilder()
      .setTitle('👋 Bienvenue !')
      .setColor(0x2ecc71)
      .setDescription(
        `Salut ${member}, bienvenue sur **${guild.name}** !\n` +
          'Lis le règlement et profite du serveur.'
      )
      .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
      .setFooter({ text: `Membre n°${guild.memberCount}` });
    await welcome.send({ embeds: [embed] }).catch(() => {});
  }

  await log(
    guild,
    logEmbed('📥 Arrivée', 0x2ecc71, `${member.user} (${member.user.tag}) a rejoint le serveur.`)
  );
}

// ───────── Commandes slash ─────────
const userOpt = (o, desc = 'Le membre') =>
  o.setName('membre').setDescription(desc).setRequired(true);
const reasonOpt = (o, required = false) =>
  o.setName('raison').setDescription('La raison').setMaxLength(200).setRequired(required);

const commands = [
  new SlashCommandBuilder()
    .setName('warn')
    .setDescription('Avertir un membre')
    .addUserOption((o) => userOpt(o))
    .addStringOption((o) => reasonOpt(o, true))
    .setDefaultMemberPermissions(P.ModerateMembers),
  new SlashCommandBuilder()
    .setName('warnings')
    .setDescription("Voir les avertissements d'un membre")
    .addUserOption((o) => userOpt(o))
    .setDefaultMemberPermissions(P.ModerateMembers),
  new SlashCommandBuilder()
    .setName('clearwarns')
    .setDescription("Effacer les avertissements d'un membre")
    .addUserOption((o) => userOpt(o))
    .setDefaultMemberPermissions(P.ModerateMembers),
  new SlashCommandBuilder()
    .setName('mute')
    .setDescription('Rendre muet un membre (timeout)')
    .addUserOption((o) => userOpt(o))
    .addIntegerOption((o) =>
      o
        .setName('minutes')
        .setDescription('Durée en minutes (max 40320 = 28 jours)')
        .setMinValue(1)
        .setMaxValue(40320)
        .setRequired(true)
    )
    .addStringOption((o) => reasonOpt(o))
    .setDefaultMemberPermissions(P.ModerateMembers),
  new SlashCommandBuilder()
    .setName('unmute')
    .setDescription('Enlever le mute d\'un membre')
    .addUserOption((o) => userOpt(o))
    .setDefaultMemberPermissions(P.ModerateMembers),
  new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Expulser un membre')
    .addUserOption((o) => userOpt(o))
    .addStringOption((o) => reasonOpt(o))
    .setDefaultMemberPermissions(P.KickMembers),
  new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Bannir un membre')
    .addUserOption((o) => userOpt(o))
    .addStringOption((o) => reasonOpt(o))
    .setDefaultMemberPermissions(P.BanMembers),
  new SlashCommandBuilder()
    .setName('unban')
    .setDescription('Débannir quelqu\'un avec son ID')
    .addStringOption((o) =>
      o.setName('id').setDescription("L'ID Discord de la personne").setRequired(true)
    )
    .setDefaultMemberPermissions(P.BanMembers),
  new SlashCommandBuilder()
    .setName('clear')
    .setDescription('Supprimer des messages dans ce salon')
    .addIntegerOption((o) =>
      o
        .setName('nombre')
        .setDescription('Nombre de messages (1 à 100)')
        .setMinValue(1)
        .setMaxValue(100)
        .setRequired(true)
    )
    .setDefaultMemberPermissions(P.ManageMessages),
  new SlashCommandBuilder()
    .setName('lock')
    .setDescription('Verrouiller ce salon (plus personne ne peut écrire)')
    .setDefaultMemberPermissions(P.ManageChannels),
  new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Déverrouiller ce salon (verrouillé avec /lock)')
    .setDefaultMemberPermissions(P.ManageChannels),
  new SlashCommandBuilder()
    .setName('slowmode')
    .setDescription('Activer le mode lent dans ce salon')
    .addIntegerOption((o) =>
      o
        .setName('secondes')
        .setDescription('Délai entre deux messages (0 pour désactiver, max 21600)')
        .setMinValue(0)
        .setMaxValue(21600)
        .setRequired(true)
    )
    .setDefaultMemberPermissions(P.ManageChannels),
].map((c) => c.setDMPermission(false));

const COMMAND_NAMES = new Set(commands.map((c) => c.name));

async function handleInteraction(i) {
  if (!i.isChatInputCommand() || !i.guild || !COMMAND_NAMES.has(i.commandName)) return false;
  const guild = i.guild;

  switch (i.commandName) {
    // ───── /warn ─────
    case 'warn': {
      if (!need(i, P.ModerateMembers)) return true;
      const member = i.options.getMember('membre');
      const reason = i.options.getString('raison', true);
      if (!member) return reply(i, '❌ Membre introuvable sur ce serveur.'), true;
      if (member.id === i.user.id || member.user.bot)
        return reply(i, '❌ Tu ne peux pas avertir ce membre.'), true;

      const count = addWarn(guild.id, member.id, reason, i.user.tag);
      await member
        .send(`⚠️ Tu as reçu un avertissement sur **${guild.name}**.\nRaison : ${reason}\nTotal : ${count}`)
        .catch(() => {});
      const action = await escalate(member, count);
      await log(
        guild,
        logEmbed(
          '⚠️ Avertissement',
          0xf1c40f,
          `**Membre :** ${member.user} (${member.user.tag})\n**Par :** ${i.user}\n` +
            `**Raison :** ${reason}\n**Total :** ${count}` +
            (action ? `\n${action}` : '')
        )
      );
      await reply(i, `✅ ${member.user.tag} averti (${count} au total).${action ? '\n' + action : ''}`);
      return true;
    }

    // ───── /warnings ─────
    case 'warnings': {
      if (!need(i, P.ModerateMembers)) return true;
      const user = i.options.getUser('membre', true);
      const list = getWarns(guild.id, user.id);
      if (!list.length) return reply(i, `✅ ${user.tag} n'a aucun avertissement.`), true;
      const lines = list
        .slice(-15)
        .map((w, n) => `**${n + 1}.** <t:${Math.floor(w.at / 1000)}:d> — ${w.reason} *(par ${w.by})*`);
      await i.reply({
        embeds: [
          new EmbedBuilder()
            .setTitle(`Avertissements de ${user.tag} (${list.length})`)
            .setColor(0xf1c40f)
            .setDescription(lines.join('\n')),
        ],
        flags: MessageFlags.Ephemeral,
      });
      return true;
    }

    // ───── /clearwarns ─────
    case 'clearwarns': {
      if (!need(i, P.ModerateMembers)) return true;
      const user = i.options.getUser('membre', true);
      delete warns[`${guild.id}:${user.id}`];
      saveWarns();
      await log(guild, logEmbed('🧹 Avertissements effacés', 0x95a5a6, `${user} par ${i.user}`));
      await reply(i, `✅ Avertissements de ${user.tag} effacés.`);
      return true;
    }

    // ───── /mute ─────
    case 'mute': {
      if (!need(i, P.ModerateMembers)) return true;
      const member = i.options.getMember('membre');
      const minutes = i.options.getInteger('minutes', true);
      const reason = i.options.getString('raison') || 'Aucune raison';
      if (!member || !member.moderatable)
        return reply(i, "❌ Impossible de mute ce membre (introuvable ou rôle trop haut)."), true;
      await member.timeout(minutes * 60_000, reason);
      await log(
        guild,
        logEmbed(
          '🔇 Mute',
          0xe67e22,
          `**Membre :** ${member.user}\n**Par :** ${i.user}\n**Durée :** ${minutes} min\n**Raison :** ${reason}`
        )
      );
      await reply(i, `✅ ${member.user.tag} mute pendant ${minutes} min.`);
      return true;
    }

    // ───── /unmute ─────
    case 'unmute': {
      if (!need(i, P.ModerateMembers)) return true;
      const member = i.options.getMember('membre');
      if (!member || !member.moderatable)
        return reply(i, '❌ Impossible de modifier ce membre.'), true;
      await member.timeout(null);
      await log(guild, logEmbed('🔊 Unmute', 0x2ecc71, `${member.user} par ${i.user}`));
      await reply(i, `✅ ${member.user.tag} n'est plus mute.`);
      return true;
    }

    // ───── /kick ─────
    case 'kick': {
      if (!need(i, P.KickMembers)) return true;
      const member = i.options.getMember('membre');
      const reason = i.options.getString('raison') || 'Aucune raison';
      if (!member || !member.kickable)
        return reply(i, "❌ Impossible d'expulser ce membre (introuvable ou rôle trop haut)."), true;
      await member.send(`👢 Tu as été expulsé de **${guild.name}**.\nRaison : ${reason}`).catch(() => {});
      await member.kick(`${reason} (par ${i.user.tag})`);
      await log(
        guild,
        logEmbed('👢 Kick', 0xe67e22, `**Membre :** ${member.user.tag}\n**Par :** ${i.user}\n**Raison :** ${reason}`)
      );
      await reply(i, `✅ ${member.user.tag} expulsé.`);
      return true;
    }

    // ───── /ban ─────
    case 'ban': {
      if (!need(i, P.BanMembers)) return true;
      const user = i.options.getUser('membre', true);
      const reason = i.options.getString('raison') || 'Aucune raison';
      const member = await guild.members.fetch(user.id).catch(() => null);
      if (member && !member.bannable)
        return reply(i, '❌ Impossible de bannir ce membre (rôle trop haut).'), true;
      if (user.id === i.user.id) return reply(i, '❌ Tu ne peux pas te bannir toi-même.'), true;
      await user.send(`🔨 Tu as été banni de **${guild.name}**.\nRaison : ${reason}`).catch(() => {});
      await guild.members.ban(user.id, { reason: `${reason} (par ${i.user.tag})` });
      await log(
        guild,
        logEmbed('🔨 Ban', 0xe74c3c, `**Membre :** ${user.tag}\n**Par :** ${i.user}\n**Raison :** ${reason}`)
      );
      await reply(i, `✅ ${user.tag} banni.`);
      return true;
    }

    // ───── /unban ─────
    case 'unban': {
      if (!need(i, P.BanMembers)) return true;
      const id = i.options.getString('id', true).trim();
      try {
        await guild.members.unban(id);
      } catch {
        return reply(i, "❌ Cet ID n'est pas dans la liste des bannis."), true;
      }
      await log(guild, logEmbed('♻️ Unban', 0x2ecc71, `ID \`${id}\` par ${i.user}`));
      await reply(i, `✅ \`${id}\` débanni.`);
      return true;
    }

    // ───── /clear ─────
    case 'clear': {
      if (!need(i, P.ManageMessages)) return true;
      const n = i.options.getInteger('nombre', true);
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const deleted = await i.channel.bulkDelete(n, true).catch(() => null);
      if (!deleted) return i.editReply('❌ Impossible de supprimer ces messages.'), true;
      await log(
        guild,
        logEmbed('🧽 Clear', 0x95a5a6, `${i.user} a supprimé **${deleted.size}** message(s) dans ${i.channel}.`)
      );
      await i.editReply(`✅ ${deleted.size} message(s) supprimé(s) (les messages de plus de 14 jours sont ignorés).`);
      return true;
    }

    // ───── /lock ─────
    case 'lock': {
      if (!need(i, P.ManageChannels)) return true;
      const everyone = guild.roles.everyone;
      const existing = i.channel.permissionOverwrites.cache.get(everyone.id);
      if (existing?.deny.has(P.SendMessages))
        return reply(i, '🔒 Ce salon est déjà verrouillé (ou en lecture seule).'), true;
      await i.channel.permissionOverwrites.edit(everyone, { SendMessages: false });
      lockedChannels.add(i.channel.id);
      await log(guild, logEmbed('🔒 Salon verrouillé', 0xe67e22, `${i.channel} par ${i.user}`));
      await i.reply('🔒 Salon verrouillé par le staff.');
      return true;
    }

    // ───── /unlock ─────
    case 'unlock': {
      if (!need(i, P.ManageChannels)) return true;
      if (!lockedChannels.has(i.channel.id))
        return reply(i, "❌ Ce salon n'a pas été verrouillé avec /lock."), true;
      await i.channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: null });
      lockedChannels.delete(i.channel.id);
      await log(guild, logEmbed('🔓 Salon déverrouillé', 0x2ecc71, `${i.channel} par ${i.user}`));
      await i.reply('🔓 Salon déverrouillé.');
      return true;
    }

    // ───── /slowmode ─────
    case 'slowmode': {
      if (!need(i, P.ManageChannels)) return true;
      const s = i.options.getInteger('secondes', true);
      await i.channel.setRateLimitPerUser(s);
      await reply(i, s ? `🐢 Mode lent : ${s} seconde(s).` : '✅ Mode lent désactivé.');
      return true;
    }
  }
  return false;
}

// ───────── Branchement des événements ─────────
function init(client) {
  client.on('messageCreate', (m) => automod(m).catch((e) => console.error('automod', e)));
  client.on('guildMemberAdd', (m) => handleJoin(m).catch((e) => console.error('join', e)));

  client.on('guildMemberRemove', (member) => {
    log(
      member.guild,
      logEmbed('📤 Départ', 0x95a5a6, `${member.user.tag} a quitté le serveur.`)
    );
  });

  client.on('messageDelete', (m) => {
    if (!m.guild || !m.author || m.author.bot || botDeleted.has(m.id)) return;
    if (/^\d+$/.test((m.content || '').trim())) return; // nombres du jeu : trop de bruit

    const pinged = m.mentions?.users?.size || m.mentions?.roles?.size;
    if (pinged) {
      return log(
        m.guild,
        logEmbed(
          '👻 Ghost ping',
          0x9b59b6,
          `**Auteur :** ${m.author}\n**Salon :** ${m.channel}\n**Message :** ${cut(m.content)}`
        )
      );
    }
    log(
      m.guild,
      logEmbed(
        '🗑️ Message supprimé',
        0x95a5a6,
        `**Auteur :** ${m.author}\n**Salon :** ${m.channel}\n**Message :** ${cut(m.content)}`
      )
    );
  });

  client.on('messageUpdate', (oldM, newM) => {
    if (!CONFIG.logEdits || !newM.guild || !newM.author || newM.author.bot) return;
    if (!oldM.content || oldM.content === newM.content) return;
    log(
      newM.guild,
      logEmbed(
        '✏️ Message modifié',
        0x3498db,
        `**Auteur :** ${newM.author}\n**Salon :** ${newM.channel}\n` +
          `**Avant :** ${cut(oldM.content, 400)}\n**Après :** ${cut(newM.content, 400)}`
      )
    );
  });
}

module.exports = { init, commands, handleInteraction };
