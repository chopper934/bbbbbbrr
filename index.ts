import {
  Client,
  GatewayIntentBits,
  Partials,
  SlashCommandBuilder,
  REST,
  Routes,
  PermissionFlagsBits,
  PresenceUpdateStatus,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder
} from "discord.js";
import "dotenv/config";

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildPresences
  ],
  partials: [Partials.Channel]
});

const retryStore = new Map<string, {
  guildId: string;
  text: string;
  attachment?: { url: string; name: string };
  memberIds: string[];
  requesterId: string;
}>();

const broadcastCommand = new SlashCommandBuilder()
 .setName("broadcast")
 .setDescription("ارسال رسالة خاصة جماعية")
 .addStringOption(o => o.setName("الرسالة").setDescription("النص").setRequired(true))
 .addStringOption(o => o.setName("النوع").setDescription("لمن ترسل").setRequired(true)
   .addChoices(
      { name: "الجميع", value: "all" },
      { name: "المتصلين فقط", value: "online" },
      { name: "الاوفلاين فقط", value: "offline" }
    ))
 .addRoleOption(o => o.setName("رتبة").setDescription("رتبة محددة").setRequired(false))
 .addUserOption(o => o.setName("يوزر").setDescription("شخص واحد").setRequired(false))
 .addAttachmentOption(o => o.setName("مرفق").setDescription("ملف").setRequired(false))
 .setDefaultMemberPermissions(PermissionFlagsBits.Administrator);

client.once("ready", async () => {
  console.log(`✅ ${client.user?.tag}`);
  const rest = new REST({ version: "10" }).setToken(process.env.TOKEN!);
  await rest.put(Routes.applicationCommands(client.user!.id), {
    body: [broadcastCommand.toJSON()]
  });
});

client.on("interactionCreate", async interaction => {
  if (interaction.isChatInputCommand() && interaction.commandName === "broadcast") {
    if (!interaction.guild) return;
    await interaction.deferReply({ ephemeral: true });

    const text = interaction.options.getString("الرسالة", true);
    const type = interaction.options.getString("النوع", true);
    const role = interaction.options.getRole("رتبة");
    const targetUser = interaction.options.getUser("يوزر");
    const attachment = interaction.options.getAttachment("مرفق");

    const members = await interaction.guild.members.fetch({ withPresences: true });
    let targets = [];

    if (targetUser) {
      const m = members.get(targetUser.id);
      if (m &&!m.user.bot) targets = [m];
    } else if (role) {
      targets = [...members.filter(m =>!m.user.bot && m.roles.cache.has(role.id)).values()];
    } else if (type === "online") {
      targets = [...members.filter(m =>!m.user.bot && m.presence && m.presence.status!== PresenceUpdateStatus.Offline).values()];
    } else if (type === "offline") {
      targets = [...members.filter(m =>!m.user.bot && (!m.presence || m.presence.status === PresenceUpdateStatus.Offline)).values()];
    } else {
      targets = [...members.filter(m =>!m.user.bot).values()];
    }

    await interaction.editReply(`⏳ بدأ الارسال لـ ${targets.length} عضو`);

    (async () => {
      let success = 0;
      let closedDM = 0;
      const failedMembers: string[] = [];

      for (let i = 0; i < targets.length; i++) {
        const member = targets[i];
        try {
          if (attachment) {
            await member.send({ content: text, files: [{ attachment: attachment.url, name: attachment.name }] });
          } else {
            await member.send({ content: text });
          }
          success++;
        } catch (err: any) {
          if (err.code === 50007) {
            closedDM++;
          } else {
            failedMembers.push(member.id);
          }
        }
        if ((i + 1) % 400 === 0) await new Promise(r => setTimeout(r, 60000));
        await new Promise(r => setTimeout(r, 2200 + Math.random() * 600));
      }

      const key = Date.now().toString(36);
      if (failedMembers.length > 0) {
        retryStore.set(key, {
          guildId: interaction.guildId!,
          text,
          attachment: attachment? { url: attachment.url, name: attachment.name } : undefined,
          memberIds: failedMembers,
          requesterId: interaction.user.id
        });
      }

      const embed = new EmbedBuilder()
       .setTitle("اكتمل البرودكاست")
       .addFields(
          { name: "نجح", value: `${success}`, inline: true },
          { name: "خاص مقفل", value: `${closedDM}`, inline: true },
          { name: "فشل مؤقت", value: `${failedMembers.length}`, inline: true }
        );

      try {
        if (failedMembers.length > 0) {
          const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
            new ButtonBuilder().setCustomId(`retry_${key}`).setLabel(`اعادة المحاولة (${failedMembers.length})`).setStyle(ButtonStyle.Primary)
          );
          await interaction.user.send({ embeds: [embed], components: [row] });
        } else {
          await interaction.user.send({ embeds: [embed] });
        }
      } catch {}
    })();
    return;
  }

  if (interaction.isButton() && interaction.customId.startsWith("retry_")) {
    await interaction.deferReply({ ephemeral: true });
    const key = interaction.customId.replace("retry_", "");
    const data = retryStore.get(key);
    if (!data) return interaction.editReply("انتهت الصلاحية");

    const guild = await client.guilds.fetch(data.guildId);
    let ok = 0;
    const still: string[] = [];

    for (const id of data.memberIds) {
      try {
        const m = await guild.members.fetch(id);
        if (data.attachment) {
          await m.send({ content: data.text, files: [{ attachment: data.attachment.url, name: data.attachment.name }] });
        } else {
          await m.send({ content: data.text });
        }
        ok++;
      } catch (err: any) {
        if (err.code!== 50007) still.push(id);
      }
      await new Promise(r => setTimeout(r, 2500));
    }

    if (still.length) {
      data.memberIds = still;
      retryStore.set(key, data);
      await interaction.editReply(`تم ${ok} وباقي ${still.length}`);
    } else {
      retryStore.delete(key);
      await interaction.editReply(`تم الكل ${ok}`);
    }
  }
});

client.login(process.env.TOKEN);