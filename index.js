// index.js - Bot Discord (discord.js v14)
// Installation : npm install discord.js
// Lancement    : node index.js

const {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  ContextMenuCommandBuilder,
  ApplicationCommandType,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} = require('discord.js');

const setupServer = require('./setupServer'); // 👈 module /setup-serveur
const moderation = require('./moderation'); // 👈 module modération / anti-spam
const tickets = require('./tickets'); // 👈 module système de tickets
const ALLOWED_USER_IDS = require('./allowedUsers'); // 👈 liste unique des IDs qui ont accès à TOUTES les commandes

const TOKEN = process.env.TOKEN; // Token mis dans les variables d'environnement de Render
const PREFIX = '!';

// Le bot ne répond aux commandes (!vouch) que dans les salons dont le nom commence par ça
// (ex: ticket-0001, ticket-pseudo). Mets TICKET_ONLY = false pour répondre partout.
const TICKET_ONLY = true;
const TICKET_PREFIX = 'ticket';

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent, // À activer aussi dans le Developer Portal
    GatewayIntentBits.GuildMembers, // 👈 À activer aussi dans le Developer Portal (Server Members Intent)
    GatewayIntentBits.DirectMessages, // 👈 pour recevoir les DM envoyés au bot
  ],
  partials: [Partials.Channel], // 👈 obligatoire pour recevoir les DM
});

moderation.init(client); // 👈 active l'anti-spam, l'anti-raid, les logs, etc.

// --- Vouch ---
// Salon trouvé par son nom : 【✅】𝙫𝙤𝙪𝙘𝙝
// Les caractères stylisés sont convertis en lettres normales pour la comparaison.
// (Le salon "✅・vouch" créé par /setup-serveur est aussi retrouvé grâce au mot "vouch".)
const VOUCH_CHANNEL_NAME = '【✅】𝙫𝙤𝙪𝙘𝙝';

const normalize = (str) => str.normalize('NFKC').toLowerCase();

async function findVouchChannel(guild) {
  const channels = await guild.channels.fetch();
  return (
    channels.find((c) => c && c.isTextBased() && c.name === VOUCH_CHANNEL_NAME) ||
    channels.find((c) => c && c.isTextBased() && normalize(c.name).includes('vouch'))
  );
}

// Calcule le prochain numéro d'avis en lisant les derniers avis du salon
// (pas de fichier, donc ça survit aux redémarrages de Render)
async function getNextVouchNumber(channel) {
  const msgs = await channel.messages.fetch({ limit: 50 });
  let max = 0;
  for (const m of msgs.values()) {
    const match = m.embeds[0]?.title?.match(/^Avis nº(\d+)/);
    if (match) max = Math.max(max, parseInt(match[1], 10));
  }
  return max + 1;
}

// --- Invitation envoyée en DM ---
// Choisit un salon public (règlement, salon système, ou premier salon texte)
// où le bot a le droit de créer une invitation.
async function findInviteChannel(guild) {
  const me = guild.members.me ?? (await guild.members.fetchMe());
  const canInvite = (c) =>
    c &&
    c.isTextBased() &&
    !c.isThread() &&
    c.permissionsFor(me)?.has(PermissionFlagsBits.CreateInstantInvite);

  if (canInvite(guild.rulesChannel)) return guild.rulesChannel;
  if (canInvite(guild.systemChannel)) return guild.systemChannel;

  const channels = await guild.channels.fetch();
  return channels.find((c) => canInvite(c)) || null;
}

// Découpe un long texte en morceaux de 2000 caractères max (limite de Discord par message),
// en coupant de préférence sur un retour à la ligne ou un espace.
function splitMessage(text, max = 2000) {
  const parts = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut < max * 0.5) cut = rest.lastIndexOf(' ', max);
    if (cut < max * 0.5) cut = max;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest.length) parts.push(rest);
  return parts;
}

// Supprime un message envoyé PAR LE BOT (salon de serveur ou DM).
// `input` = lien du message, ou simple ID du message (dans le salon courant).
async function deleteBotMessage(input, currentChannelId) {
  let channelId;
  let messageId;
  const link = input.trim().match(/channels\/(?:@me|\d+)\/(\d+)\/(\d+)/);
  if (link) {
    [, channelId, messageId] = link;
  } else if (/^\d{17,20}$/.test(input.trim())) {
    channelId = currentChannelId;
    messageId = input.trim();
  } else if (/^(\d{17,20})[\s\/:-]+(\d{17,20})$/.test(input.trim())) {
    [, channelId, messageId] = input.trim().match(/^(\d{17,20})[\s\/:-]+(\d{17,20})$/);
  } else {
    return '❌ Donne le **lien du message** (clic droit → Copier le lien du message) ou son ID.';
  }

  const ch = await client.channels.fetch(channelId).catch(() => null);
  if (!ch || !ch.isTextBased()) return '❌ Salon introuvable.';
  const msg = await ch.messages.fetch(messageId).catch(() => null);
  if (!msg) return '❌ Message introuvable (déjà supprimé ?).';
  if (msg.author.id !== client.user.id) return "❌ Ce message n'a pas été envoyé par le bot.";

  await msg.delete();
  return '🗑️ Message supprimé.';
}

// Commandes slash
const slashCommands = [
  setupServer.data.setDMPermission(false), // 👈 commande /setup-serveur
  ...moderation.commands, // 👈 /warn /mute /kick /ban /clear /lock etc.
  ...tickets.commands, // 👈 /ticket-panel /ticket-add /ticket-remove /ticket-close
  // 👇 /message <salon> : ouvre une fenêtre pour écrire un long message que le bot envoie
  new SlashCommandBuilder()
    .setName('message')
    .setDescription('Faire envoyer un message par le bot dans un salon')
    .addStringOption((o) =>
      o.setName('salon').setDescription('ID du salon (ou mention #salon)').setRequired(true)
    )
    .addAttachmentOption((o) => o.setName('fichier1').setDescription('Fichier à envoyer (optionnel)'))
    .addAttachmentOption((o) => o.setName('fichier2').setDescription('2e fichier (optionnel)'))
    .addAttachmentOption((o) => o.setName('fichier3').setDescription('3e fichier (optionnel)'))
    .addAttachmentOption((o) => o.setName('fichier4').setDescription('4e fichier (optionnel)'))
    .addAttachmentOption((o) => o.setName('fichier5').setDescription('5e fichier (optionnel)'))
    .setDMPermission(false),
  // 👇 /dm <utilisateur> <message> : envoie un message privé à quelqu'un via le bot
  new SlashCommandBuilder()
    .setName('dm')
    .setDescription("Envoyer un message privé à quelqu'un via le bot")
    .addUserOption((o) => o.setName('utilisateur').setDescription('La personne').setRequired(true))
    .addStringOption((o) =>
      o.setName('message').setDescription('Ton message').setRequired(true).setMaxLength(6000)
    )
    .addAttachmentOption((o) => o.setName('fichier').setDescription('Fichier (optionnel)'))
    .setDMPermission(false),
  // 👇 /supprimer <lien> : supprime un message envoyé par le bot (serveur ou DM)
  new SlashCommandBuilder()
    .setName('supprimer')
    .setDescription('Supprimer un message envoyé par le bot (lien ou ID du message)')
    .addStringOption((o) =>
      o.setName('lien').setDescription('Lien (ou ID) du message à supprimer').setRequired(true)
    )
    .setDMPermission(false),
  // 👇 Clic droit sur un message du bot → Applications → "Supprimer ce message du bot"
  new ContextMenuCommandBuilder()
    .setName('Supprimer ce message du bot')
    .setType(ApplicationCommandType.Message)
    .setDMPermission(false),
]
  // 👇 Retire la restriction "admin seulement" de Discord sur TOUTES les commandes :
  // sinon Discord les cache aux non-admins, même si leur ID est dans la liste.
  // La sécurité est assurée par la liste d'IDs (allowedUsers.js).
  .map((c) => ({ ...c.toJSON(), default_member_permissions: null }));

// Fichiers joints à /message en attente du texte de la fenêtre (modal).
// Clé = id de l'interaction, supprimée après envoi ou au bout de 15 minutes.
const pendingMessageFiles = new Map();

async function registerCommands(guild) {
  await guild.commands.set(slashCommands).catch((err) => {
    console.error(`Impossible d'enregistrer les commandes sur ${guild.name}`, err);
  });
}

client.once('clientReady', async () => {
  console.log(`Logged in as ${client.user.tag}`);
  // Enregistrement par serveur : les commandes apparaissent tout de suite
  for (const guild of client.guilds.cache.values()) {
    await registerCommands(guild);
  }
});

client.on('guildCreate', (guild) => registerCommands(guild));

// ---------- Interactions : tickets (boutons + commandes), modération et /setup-serveur ----------
client.on('interactionCreate', async (interaction) => {
  if (!interaction.guild) return;

  try {
    // 👇 VÉRIFICATION UNIQUE : seules les personnes de allowedUsers.js peuvent utiliser les commandes /.
    // (Les boutons, par ex. ceux des tickets, restent utilisables par tout le monde.)
    if (
      (interaction.isChatInputCommand() || interaction.isMessageContextMenuCommand()) &&
      !ALLOWED_USER_IDS.includes(interaction.user.id)
    ) {
      return interaction.reply({
        content: "❌ Tu n'as pas accès aux commandes du bot.",
        ephemeral: true,
      });
    }

    // 👇 Bouton "Supprimer" affiché sous la confirmation de /dm
    if (interaction.isButton() && interaction.customId.startsWith('delbot:')) {
      if (!ALLOWED_USER_IDS.includes(interaction.user.id)) {
        return interaction.reply({ content: "❌ Tu n'as pas accès à ce bouton.", ephemeral: true });
      }
      const [, channelId, messageId] = interaction.customId.split(':');
      await interaction.deferReply({ ephemeral: true });
      const result = await deleteBotMessage(
        `https://discord.com/channels/@me/${channelId}/${messageId}`,
        interaction.channelId
      ).catch((err) => {
        console.error('delbot', err);
        return '❌ Impossible de supprimer ce message.';
      });
      return interaction.editReply(result);
    }

    // 👇 Clic droit sur un message du bot → "Supprimer ce message du bot"
    if (interaction.isMessageContextMenuCommand() && interaction.commandName === 'Supprimer ce message du bot') {
      const target = interaction.targetMessage;
      if (target.author.id !== client.user.id) {
        return interaction.reply({ content: "❌ Ce message n'a pas été envoyé par le bot.", ephemeral: true });
      }
      await target.delete().catch(() => {});
      return interaction.reply({ content: '🗑️ Message supprimé.', ephemeral: true });
    }

    // 👇 /message : réception du texte écrit dans la fenêtre (modal), envoi découpé en morceaux
    if (interaction.isModalSubmit() && interaction.customId.startsWith('msg:')) {
      if (!ALLOWED_USER_IDS.includes(interaction.user.id)) {
        return interaction.reply({
          content: "❌ Tu n'as pas la permission d'utiliser cette commande.",
          ephemeral: true,
        });
      }

      const [, channelId, key] = interaction.customId.split(':');
      const text = interaction.fields.getTextInputValue('texte').trim();

      const files = pendingMessageFiles.get(key);
      if (!files) {
        return interaction.reply({
          content: '❌ Cette fenêtre a expiré, relance /message.',
          ephemeral: true,
        });
      }
      pendingMessageFiles.delete(key);

      if (!text && files.length === 0) {
        return interaction.reply({
          content: '❌ Il faut au moins un texte ou un fichier.',
          ephemeral: true,
        });
      }

      const target = await interaction.guild.channels.fetch(channelId).catch(() => null);
      if (!target || !target.isTextBased()) {
        return interaction.reply({ content: '❌ Salon introuvable.', ephemeral: true });
      }

      await interaction.deferReply({ ephemeral: true });
      try {
        const parts = text ? splitMessage(text) : [];
        const fileList = files.map((f) => ({ attachment: f.url, name: f.name }));

        if (parts.length === 0) {
          // Fichiers seulement
          await target.send({ files: fileList });
        } else {
          // Le texte d'abord, les fichiers avec le dernier morceau
          for (let i = 0; i < parts.length; i++) {
            const isLast = i === parts.length - 1;
            await target.send({
              content: parts[i],
              ...(isLast && fileList.length ? { files: fileList } : {}),
            });
          }
        }

        const nbMsg = Math.max(parts.length, 1);
        return interaction.editReply(
          `✅ Envoyé dans ${target}` +
            (nbMsg > 1 ? ` (${nbMsg} messages)` : '') +
            (files.length ? ` avec ${files.length} fichier${files.length > 1 ? 's' : ''}.` : '.')
        );
      } catch (err) {
        console.error('/message', err);
        return interaction.editReply(
          "❌ Envoi impossible : il me manque une permission (écrire / joindre des fichiers) ou un fichier est trop lourd pour ce serveur."
        );
      }
    }

    // 👇 boutons et commandes des tickets
    if (await tickets.handleInteraction(interaction)) return;

    if (!interaction.isChatInputCommand()) return;

    // 👇 commandes de modération (/warn, /mute, /kick, /ban, /clear, /lock...)
    if (await moderation.handleInteraction(interaction)) return;

    // 👇 /setup-serveur
    if (interaction.commandName === 'setup-serveur') {
      return setupServer.execute(interaction);
    }

    // 👇 /dm <utilisateur> <message> : message privé envoyé par le bot
    if (interaction.commandName === 'dm') {
      const user = interaction.options.getUser('utilisateur');
      const text = interaction.options.getString('message');
      const att = interaction.options.getAttachment('fichier');

      await interaction.deferReply({ ephemeral: true });
      if (user.bot) return interaction.editReply("❌ C'est un bot.");

      try {
        const parts = splitMessage(text);
        const sent = [];
        for (let i = 0; i < parts.length; i++) {
          const isLast = i === parts.length - 1;
          sent.push(
            await user.send({
              content: parts[i],
              ...(isLast && att ? { files: [{ attachment: att.url, name: att.name }] } : {}),
            })
          );
        }
        // Un bouton "Supprimer" par message envoyé (pas besoin de copier de lien)
        const row = new ActionRowBuilder().addComponents(
          sent.map((m, i) =>
            new ButtonBuilder()
              .setCustomId(`delbot:${m.channelId}:${m.id}`)
              .setLabel(sent.length > 1 ? `Supprimer (${i + 1}/${sent.length})` : 'Supprimer ce message')
              .setEmoji('🗑️')
              .setStyle(ButtonStyle.Danger)
          )
        );
        return interaction.editReply({
          content:
            `✅ Message envoyé à ${user.tag}.\n` +
            `Pour le supprimer chez lui, appuie sur le bouton ci-dessous.\n` +
            '```\n' + sent.map((m) => m.url).join('\n') + '\n```',
          components: [row],
        });
      } catch (err) {
        console.error('/dm', err);
        return interaction.editReply(
          "❌ Impossible : ses DM sont fermés ou vous n'avez plus de serveur en commun."
        );
      }
    }

    // 👇 /supprimer <lien> : supprime un message du bot
    if (interaction.commandName === 'supprimer') {
      await interaction.deferReply({ ephemeral: true });
      const result = await deleteBotMessage(
        interaction.options.getString('lien'),
        interaction.channelId
      ).catch((err) => {
        console.error('/supprimer', err);
        return '❌ Impossible de supprimer ce message.';
      });
      return interaction.editReply(result);
    }

    // 👇 /message <salon> : vérifie le salon puis ouvre la fenêtre d'écriture
    if (interaction.commandName === 'message') {
      const channelId = interaction.options.getString('salon').replace(/[<#>\s]/g, '');

      const target = await interaction.guild.channels.fetch(channelId).catch(() => null);
      if (!target || !target.isTextBased()) {
        return interaction.reply({
          content: "❌ Salon introuvable. Vérifie l'ID (clic droit sur le salon → Copier l'identifiant).",
          ephemeral: true,
        });
      }

      // Fichiers joints à la commande (on les garde le temps que le texte soit écrit)
      const files = [];
      for (let i = 1; i <= 5; i++) {
        const att = interaction.options.getAttachment(`fichier${i}`);
        if (att) files.push({ url: att.url, name: att.name });
      }
      pendingMessageFiles.set(interaction.id, files);
      setTimeout(() => pendingMessageFiles.delete(interaction.id), 15 * 60 * 1000);

      const modal = new ModalBuilder()
        .setCustomId(`msg:${target.id}:${interaction.id}`)
        .setTitle(`Message pour #${target.name}`.slice(0, 45))
        .addComponents(
          new ActionRowBuilder().addComponents(
            new TextInputBuilder()
              .setCustomId('texte')
              .setLabel(
                files.length
                  ? `Texte (optionnel, ${files.length} fichier(s) joint(s))`
                  : 'Ton message (4000 caractères max)'
              )
              .setStyle(TextInputStyle.Paragraph)
              .setRequired(files.length === 0)
              .setMaxLength(4000)
          )
        );

      return interaction.showModal(modal);
    }
  } catch (err) {
    console.error('interactionCreate', err);
    const msg = { content: '❌ Une erreur est survenue.', ephemeral: true };
    if (interaction.deferred || interaction.replied) {
      interaction.followUp(msg).catch(() => {});
    } else {
      interaction.reply(msg).catch(() => {});
    }
  }
});

client.on('messageCreate', async (message) => {
  if (message.author.bot) return;

  // 👇 Quelqu'un écrit au bot en DM : on le transfère dans un salon privé du staff
  if (!message.guild) {
    const logId = process.env.DM_LOG_CHANNEL_ID;
    if (!logId) {
      console.log('DM reçu mais la variable DM_LOG_CHANNEL_ID est absente sur Render.');
      return;
    }
    const ch = await client.channels.fetch(logId).catch((e) => {
      console.error('DM relais : salon introuvable ou inaccessible', e.message);
      return null;
    });
    if (!ch) return;

    const embed = new EmbedBuilder()
      .setColor(0x5865f2)
      .setAuthor({
        name: `${message.author.tag} (${message.author.id})`,
        iconURL: message.author.displayAvatarURL(),
      })
      .setDescription((message.content || '*(pas de texte)*').slice(0, 4000))
      .setTimestamp();
    const files = [...message.attachments.values()].map((a) => ({ attachment: a.url, name: a.name }));
    return ch.send({ embeds: [embed], files }).catch((e) => console.error('DM relais : envoi impossible', e.message));
  }

  if (!message.content.startsWith(PREFIX)) return;

  const args = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const command = args.shift().toLowerCase();

  // ---------- !inviter @personne1 @personne2 ... (personnes autorisées, tous les salons) ----------
  if (command === 'inviter') {
    if (!ALLOWED_USER_IDS.includes(message.author.id)) {
      return message.reply("❌ Tu n'as pas la permission d'utiliser cette commande.");
    }

    // Récupère les mentions ET les ID écrits à la main
    const ids = new Set(message.mentions.users.keys());
    for (const a of args) {
      const id = a.replace(/[<@!>]/g, '');
      if (/^\d{17,20}$/.test(id)) ids.add(id);
    }

    if (ids.size === 0) {
      return message.reply('❌ Utilisation : `!inviter @personne1 @personne2 ...`');
    }
    if (ids.size > 10) {
      return message.reply('❌ Maximum 10 personnes à la fois.');
    }

    const inviteChannel = await findInviteChannel(message.guild);
    if (!inviteChannel) {
      return message.reply("❌ Je n'ai la permission de créer une invitation dans aucun salon.");
    }

    const ok = [];
    const failed = [];

    for (const id of ids) {
      try {
        const user = await client.users.fetch(id);
        if (user.bot) {
          failed.push(`${user.username} (c'est un bot)`);
          continue;
        }
        // Lien permanent : n'expire jamais, utilisations illimitées.
        // unique: false => Discord réutilise le même lien au lieu d'en créer un nouveau à chaque envoi
        // (évite d'atteindre la limite de 1000 invitations du serveur).
        const invite = await inviteChannel.createInvite({
          maxAge: 0,
          maxUses: 0,
          unique: false,
          reason: `Invitation pour ${user.tag} par ${message.author.tag}`,
        });
        // Message normal (pas d'embed) pour que Discord affiche la carte du serveur sous le lien
        await user.send(
          `🔥 **Rejoins notre Discord pour avoir le meilleur FiveM :**\n\n` +
            `• Replace\n` +
            `• Soundpack\n` +
            `• Citizen\n` +
            `• ReShade\n` +
            `• Et bien plus encore !\n\n` +
            `👉 ${invite.url}`
        );
        ok.push(user.username);
      } catch (err) {
        console.error('!inviter', err);
        failed.push(id);
      }
      await new Promise((r) => setTimeout(r, 2000)); // pause pour éviter les limites de Discord
    }

    let reply = '';
    if (ok.length) reply += `✅ Invitation envoyée à : ${ok.join(', ')}\n`;
    if (failed.length) reply += `❌ Échec (DM fermés ou ID invalide) : ${failed.join(', ')}`;
    return message.reply(reply);
  }

  // ---------- !dm ID1 ID2 ... ton message (personnes autorisées, tous les salons) ----------
  // Exemple : !dm 123456789012345678 987654321098765432 Salut, voici mon message !
  if (command === 'dm') {
    if (!ALLOWED_USER_IDS.includes(message.author.id)) {
      return message.reply("❌ Tu n'as pas la permission d'utiliser cette commande.");
    }

    // Les premiers éléments (ID ou mentions) sont les destinataires, le reste est le message
    // (on garde les retours à la ligne du message)
    let rest = message.content.slice(PREFIX.length).trim().slice(command.length).trim();
    const ids = new Set();
    let m;
    while ((m = rest.match(/^<?@?!?(\d{17,20})>?(\s+|$)/))) {
      ids.add(m[1]);
      rest = rest.slice(m[0].length);
    }
    const text = rest.trim();
    const files = [...message.attachments.values()].map((a) => ({ attachment: a.url, name: a.name }));

    if (ids.size === 0 || (!text && files.length === 0)) {
      return message.reply('❌ Utilisation : `!dm ID1 ID2 ... ton message`');
    }
    if (ids.size > 10) {
      return message.reply('❌ Maximum 10 personnes à la fois.');
    }

    const ok = [];
    const failed = [];

    for (const id of ids) {
      try {
        const user = await client.users.fetch(id);
        if (user.bot) {
          failed.push(`${user.username} (c'est un bot)`);
          continue;
        }
        const parts = text ? splitMessage(text) : [];
        if (parts.length === 0) {
          await user.send({ files });
        } else {
          for (let i = 0; i < parts.length; i++) {
            const isLast = i === parts.length - 1;
            await user.send({
              content: parts[i],
              ...(isLast && files.length ? { files } : {}),
            });
          }
        }
        ok.push(user.username);
      } catch (err) {
        console.error('!dm', err);
        failed.push(id);
      }
      await new Promise((r) => setTimeout(r, 2000)); // pause pour éviter les limites de Discord
    }

    let reply = '';
    if (ok.length) reply += `✅ Message envoyé à : ${ok.join(', ')}\n`;
    if (failed.length) reply += `❌ Échec (DM fermés, pas de serveur en commun ou ID invalide) : ${failed.join(', ')}`;
    return message.reply(reply);
  }

  if (TICKET_ONLY && !message.channel.name?.startsWith(TICKET_PREFIX)) return;

  // ---------- !vouch / !avis ----------
  if (command === 'vouch' || command === 'avis') {
    const note = parseInt(args[0], 10);
    const text = args.slice(1).join(' ');

    if (!note || note < 1 || note > 5 || !text) {
      return message.reply(
        '❌ Utilisation : `!vouch <note de 1 à 5> <ton avis>`\nExemple : `!vouch 5 Super service !`'
      );
    }

    const vouchChannel = await findVouchChannel(message.guild).catch(() => null);
    if (!vouchChannel) {
      return message.reply('❌ Salon vouch introuvable, préviens un admin.');
    }

    const number = await getNextVouchNumber(vouchChannel);
    const stars = '★'.repeat(note) + '☆'.repeat(5 - note);

    const embed = new EmbedBuilder()
      .setTitle(`Avis nº${number}`)
      .setColor(0x5865f2)
      .setThumbnail(message.author.displayAvatarURL({ size: 256 }))
      .addFields(
        { name: 'Client', value: `${message.author}`, inline: true },
        { name: 'Note', value: `${stars} (${note}/5)`, inline: true },
        { name: 'Avis', value: `> ${text.slice(0, 1000)}` }
      )
      .setTimestamp();

    try {
      await vouchChannel.send({ embeds: [embed] });
    } catch (err) {
      console.error(err);
      return message.reply("❌ Impossible d'envoyer l'avis, préviens un admin.");
    }

    await message.reply(`✅ Merci pour ton avis ! Il a été posté dans ${vouchChannel}.`);
  }
});

client.login(TOKEN);

// Mini serveur pour que Render détecte un port ouvert
require('http')
  .createServer((req, res) => res.end('DXT Bot en ligne'))
  .listen(process.env.PORT || 10000);
