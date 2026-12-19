// tickets.js - Système de tickets (discord.js v14)
//
// Branchement dans index.js :
//   const tickets = require('./tickets');
//   ...tickets.commands                                  // dans la liste slashCommands
//   if (await tickets.handleInteraction(interaction)) return;   // au début de interactionCreate
//
// Aucun nouvel intent requis. Le bot a besoin des permissions :
// Gérer les salons, Voir les salons, Envoyer des messages, Joindre des fichiers.
//
// Pas de fichier de sauvegarde : le propriétaire du ticket est stocké dans le topic du salon,
// donc tout survit aux redémarrages de Render.

const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  SlashCommandBuilder,
  PermissionFlagsBits: P,
  ChannelType,
  MessageFlags,
  AttachmentBuilder,
} = require('discord.js');

// ═══════════════════════════ CONFIG ═══════════════════════════
const CONFIG = {
  // Catégorie où les tickets sont créés (trouvée par un mot de son nom, ex: "🎫・SUPPORT").
  // Si elle n'existe pas, le ticket est créé dans la catégorie du salon du panneau.
  categoryKeyword: 'support',
  logsKeyword: 'logs', // salon où sont envoyés les transcripts

  // Rôles staff qui voient tous les tickets (noms créés par /setup-serveur)
  staffRoleNames: ['👑 Owner', '🛡️ Admin', '🔨 Modérateur'],
  // Rôles mentionnés à l'ouverture d'un ticket ([] pour ne ping personne)
  pingRoleNames: ['🔨 Modérateur'],

  // Types de tickets = un bouton chacun sur le panneau
  types: {
    achat: { label: 'Achat', emoji: '🛒', style: ButtonStyle.Success, intro: 'Dis-nous ce que tu souhaites acheter.' },
    support: { label: 'Support', emoji: '🛠️', style: ButtonStyle.Primary, intro: 'Explique-nous ton problème en détail.' },
    autre: { label: 'Autre', emoji: '❓', style: ButtonStyle.Secondary, intro: 'Dis-nous ce dont tu as besoin.' },
  },

  maxTicketsPerUser: 1,
  closeDelaySeconds: 5,
  transcriptMaxMessages: 1000,
  dmTranscriptToUser: true,
};
// ══════════════════════════════════════════════════════════════

const TOPIC_RE = /^ticket:(\d+)\|(\w+)/;

const USER_PERMS = [
  P.ViewChannel,
  P.SendMessages,
  P.ReadMessageHistory,
  P.AttachFiles,
  P.EmbedLinks,
  P.AddReactions,
];
const STAFF_PERMS = [...USER_PERMS, P.ManageMessages];

// ───────── Utilitaires ─────────
const reply = (i, content) => i.reply({ content, flags: MessageFlags.Ephemeral });

const isTicket = (ch) => ch && ch.type === ChannelType.GuildText && TOPIC_RE.test(ch.topic || '');
const ticketOwnerId = (ch) => (ch.topic || '').match(TOPIC_RE)?.[1] || null;
const ticketType = (ch) => (ch.topic || '').match(TOPIC_RE)?.[2] || 'autre';

function isStaff(member) {
  return (
    member.permissions.has(P.Administrator) ||
    member.permissions.has(P.ManageMessages) ||
    member.permissions.has(P.ModerateMembers) ||
    member.roles.cache.some((r) => CONFIG.staffRoleNames.includes(r.name))
  );
}

const rolesByName = (guild, names) =>
  names.map((n) => guild.roles.cache.find((r) => r.name === n)).filter(Boolean);

function findLogsChannel(guild) {
  return guild.channels.cache.find(
    (c) => c.type === ChannelType.GuildText && c.name.includes(CONFIG.logsKeyword)
  );
}

function findUserTickets(guild, userId) {
  return guild.channels.cache.filter(
    (c) => isTicket(c) && ticketOwnerId(c) === userId
  );
}

function ticketButtons(claimed = false) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('ticket_claim')
      .setLabel(claimed ? 'Pris en charge' : 'Prendre en charge')
      .setEmoji('🙋')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(claimed),
    new ButtonBuilder()
      .setCustomId('ticket_close')
      .setLabel('Fermer le ticket')
      .setEmoji('🔒')
      .setStyle(ButtonStyle.Danger)
  );
}

// ───────── Ouverture ─────────
async function openTicket(i, typeKey) {
  const type = CONFIG.types[typeKey];
  if (!type) return reply(i, '❌ Type de ticket inconnu.');

  await i.deferReply({ flags: MessageFlags.Ephemeral });
  const { guild, user } = i;

  const existing = findUserTickets(guild, user.id);
  if (existing.size >= CONFIG.maxTicketsPerUser) {
    return i.editReply(`❌ Tu as déjà un ticket ouvert : ${existing.first()}`);
  }

  const staffRoles = rolesByName(guild, CONFIG.staffRoleNames);
  const category =
    guild.channels.cache.find(
      (c) =>
        c.type === ChannelType.GuildCategory &&
        c.name.toLowerCase().includes(CONFIG.categoryKeyword)
    )?.id ||
    i.channel?.parentId ||
    null;

  const baseName = user.username.toLowerCase().replace(/[^a-z0-9]/g, '') || 'user';

  try {
    const channel = await guild.channels.create({
      name: `ticket-${baseName}`.slice(0, 90), // commence par "ticket" : !vouch fonctionne dedans
      type: ChannelType.GuildText,
      parent: category,
      topic: `ticket:${user.id}|${typeKey}`,
      permissionOverwrites: [
        { id: guild.roles.everyone.id, deny: [P.ViewChannel] },
        { id: user.id, allow: USER_PERMS },
        {
          id: guild.members.me.id,
          allow: [...STAFF_PERMS, P.ManageChannels],
        },
        ...staffRoles.map((r) => ({ id: r.id, allow: STAFF_PERMS })),
      ],
      reason: `Ticket ${type.label} ouvert par ${user.tag}`,
    });

    const pings = rolesByName(guild, CONFIG.pingRoleNames);
    const embed = new EmbedBuilder()
      .setTitle(`${type.emoji} Ticket ${type.label}`)
      .setColor(0x5865f2)
      .setDescription(
        `Salut ${user}, bienvenue dans ton ticket !\n${type.intro}\n\n` +
          `Un membre du staff va te répondre dès que possible.`
      )
      .setFooter({ text: 'Utilise le bouton ci-dessous pour fermer le ticket.' })
      .setTimestamp();

    await channel.send({
      content: `${user} ${pings.join(' ')}`.trim(),
      embeds: [embed],
      components: [ticketButtons()],
      allowedMentions: { users: [user.id], roles: pings.map((r) => r.id) },
    });

    await logTo(
      guild,
      new EmbedBuilder()
        .setTitle('🎫 Ticket ouvert')
        .setColor(0x2ecc71)
        .setDescription(
          `**Membre :** ${user} (${user.tag})\n**Type :** ${type.label}\n**Salon :** ${channel}`
        )
        .setTimestamp()
    );

    await i.editReply(`✅ Ton ticket a été créé : ${channel}`);
  } catch (err) {
    console.error('openTicket', err);
    await i.editReply(
      '❌ Impossible de créer le ticket (catégorie pleine ou permissions manquantes). Préviens un admin.'
    );
  }
}

async function logTo(guild, embed, files = []) {
  const ch = findLogsChannel(guild);
  if (ch) await ch.send({ embeds: [embed], files }).catch(() => {});
}

// ───────── Transcript ─────────
async function buildTranscript(channel) {
  const all = [];
  let before;
  while (all.length < CONFIG.transcriptMaxMessages) {
    const batch = await channel.messages.fetch({ limit: 100, before }).catch(() => null);
    if (!batch || !batch.size) break;
    all.push(...batch.values());
    before = batch.last().id;
  }
  all.reverse();

  const lines = all.map((m) => {
    const time = new Date(m.createdTimestamp).toISOString().replace('T', ' ').slice(0, 19);
    const text = m.content || (m.embeds.length ? '[embed]' : '');
    const files = m.attachments.size ? ' ' + m.attachments.map((a) => a.url).join(' ') : '';
    return `[${time}] ${m.author.tag}: ${text}${files}`;
  });

  return new AttachmentBuilder(Buffer.from(lines.join('\n') || '(aucun message)', 'utf8'), {
    name: `transcript-${channel.name}.txt`,
  });
}

// ───────── Fermeture ─────────
async function closeTicket(channel, closer) {
  const guild = channel.guild;
  const ownerId = ticketOwnerId(channel);
  const typeKey = ticketType(channel);

  await channel
    .send(`🔒 Ticket fermé par ${closer}. Suppression dans ${CONFIG.closeDelaySeconds} secondes...`)
    .catch(() => {});

  const transcript = await buildTranscript(channel);

  await logTo(
    guild,
    new EmbedBuilder()
      .setTitle('🔒 Ticket fermé')
      .setColor(0xe74c3c)
      .setDescription(
        `**Salon :** #${channel.name}\n` +
          `**Propriétaire :** ${ownerId ? `<@${ownerId}>` : 'inconnu'}\n` +
          `**Type :** ${CONFIG.types[typeKey]?.label || typeKey}\n` +
          `**Fermé par :** ${closer}`
      )
      .setTimestamp(),
    [transcript]
  );

  if (CONFIG.dmTranscriptToUser && ownerId) {
    const owner = await guild.members.fetch(ownerId).catch(() => null);
    if (owner) {
      await owner
        .send({
          content: `🎫 Ton ticket sur **${guild.name}** a été fermé. Voici la conversation :`,
          files: [transcript],
        })
        .catch(() => {});
    }
  }

  setTimeout(() => channel.delete('Ticket fermé').catch(() => {}), CONFIG.closeDelaySeconds * 1000);
}

// ───────── Commandes slash ─────────
const commands = [
  new SlashCommandBuilder()
    .setName('ticket-panel')
    .setDescription('Envoie le panneau pour ouvrir des tickets dans ce salon')
    .setDefaultMemberPermissions(P.ManageGuild),
  new SlashCommandBuilder()
    .setName('ticket-add')
    .setDescription('Ajouter un membre à ce ticket')
    .addUserOption((o) => o.setName('membre').setDescription('Le membre').setRequired(true))
    .setDefaultMemberPermissions(P.ManageMessages),
  new SlashCommandBuilder()
    .setName('ticket-remove')
    .setDescription('Retirer un membre de ce ticket')
    .addUserOption((o) => o.setName('membre').setDescription('Le membre').setRequired(true))
    .setDefaultMemberPermissions(P.ManageMessages),
  new SlashCommandBuilder()
    .setName('ticket-close')
    .setDescription('Fermer ce ticket')
    .setDefaultMemberPermissions(P.ManageMessages),
].map((c) => c.setDMPermission(false));

const COMMAND_NAMES = new Set(commands.map((c) => c.name));

async function sendPanel(i) {
  const embed = new EmbedBuilder()
    .setTitle('🎫 Ouvrir un ticket')
    .setColor(0x5865f2)
    .setDescription(
      'Besoin d\'aide ou envie de passer commande ?\n' +
        'Clique sur le bouton correspondant ci-dessous pour ouvrir un ticket privé avec le staff.\n\n' +
        Object.values(CONFIG.types)
          .map((t) => `${t.emoji} **${t.label}**`)
          .join('\n')
    );

  const row = new ActionRowBuilder().addComponents(
    Object.entries(CONFIG.types).map(([key, t]) =>
      new ButtonBuilder()
        .setCustomId(`ticket_open:${key}`)
        .setLabel(t.label)
        .setEmoji(t.emoji)
        .setStyle(t.style)
    )
  );

  await i.channel.send({ embeds: [embed], components: [row] });
  await reply(i, '✅ Panneau envoyé.');
}

// ───────── Gestionnaire principal ─────────
async function handleInteraction(i) {
  if (!i.guild) return false;

  // ───── Boutons ─────
  if (i.isButton()) {
    const id = i.customId;

    if (id.startsWith('ticket_open:')) {
      await openTicket(i, id.split(':')[1]);
      return true;
    }

    if (!id.startsWith('ticket_')) return false;

    if (!isTicket(i.channel)) {
      await reply(i, "❌ Ce n'est pas un salon de ticket.");
      return true;
    }

    if (id === 'ticket_claim') {
      if (!isStaff(i.member)) {
        await reply(i, '❌ Seul le staff peut prendre en charge un ticket.');
        return true;
      }
      await i.update({ components: [ticketButtons(true)] });
      await i.channel.send(`🙋 Ticket pris en charge par ${i.user}.`);
      return true;
    }

    if (id === 'ticket_close') {
      const allowed = isStaff(i.member) || i.user.id === ticketOwnerId(i.channel);
      if (!allowed) {
        await reply(i, "❌ Tu ne peux pas fermer ce ticket.");
        return true;
      }
      await i.reply({
        content: 'Tu es sûr de vouloir fermer ce ticket ?',
        flags: MessageFlags.Ephemeral,
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId('ticket_close_confirm')
              .setLabel('Confirmer')
              .setStyle(ButtonStyle.Danger),
            new ButtonBuilder()
              .setCustomId('ticket_close_cancel')
              .setLabel('Annuler')
              .setStyle(ButtonStyle.Secondary)
          ),
        ],
      });
      return true;
    }

    if (id === 'ticket_close_confirm') {
      const allowed = isStaff(i.member) || i.user.id === ticketOwnerId(i.channel);
      if (!allowed) {
        await reply(i, "❌ Tu ne peux pas fermer ce ticket.");
        return true;
      }
      await i.update({ content: '✅ Fermeture en cours...', components: [] });
      await closeTicket(i.channel, i.user);
      return true;
    }

    if (id === 'ticket_close_cancel') {
      await i.update({ content: 'Fermeture annulée.', components: [] });
      return true;
    }

    return false;
  }

  // ───── Commandes slash ─────
  if (!i.isChatInputCommand() || !COMMAND_NAMES.has(i.commandName)) return false;

  if (i.commandName === 'ticket-panel') {
    if (!i.memberPermissions.has(P.ManageGuild)) {
      await reply(i, "❌ Tu n'as pas la permission d'utiliser cette commande.");
      return true;
    }
    await sendPanel(i);
    return true;
  }

  // Les autres commandes ne marchent que dans un ticket et pour le staff
  if (!isTicket(i.channel)) {
    await reply(i, "❌ Cette commande s'utilise uniquement dans un ticket.");
    return true;
  }
  if (!isStaff(i.member)) {
    await reply(i, "❌ Tu n'as pas la permission d'utiliser cette commande.");
    return true;
  }

  if (i.commandName === 'ticket-add') {
    const user = i.options.getUser('membre', true);
    await i.channel.permissionOverwrites.edit(user.id, {
      ViewChannel: true,
      SendMessages: true,
      ReadMessageHistory: true,
      AttachFiles: true,
    });
    await i.reply(`➕ ${user} a été ajouté au ticket par ${i.user}.`);
    return true;
  }

  if (i.commandName === 'ticket-remove') {
    const user = i.options.getUser('membre', true);
    if (user.id === ticketOwnerId(i.channel)) {
      await reply(i, '❌ Tu ne peux pas retirer le propriétaire du ticket. Ferme-le plutôt.');
      return true;
    }
    await i.channel.permissionOverwrites.delete(user.id).catch(() => {});
    await i.reply(`➖ ${user.tag} a été retiré du ticket par ${i.user}.`);
    return true;
  }

  if (i.commandName === 'ticket-close') {
    await i.reply('🔒 Fermeture du ticket...');
    await closeTicket(i.channel, i.user);
    return true;
  }

  return false;
}

module.exports = { commands, handleInteraction };
