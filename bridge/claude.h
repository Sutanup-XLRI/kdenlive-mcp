// SPDX-License-Identifier: GPL-3.0-or-later
//
// The user's own Claude Code, run in the background and talked to over its streaming JSON
// interface. It signs in by itself; no sign-in passes through here.
// Also: the chats it keeps on this computer, to carry one on or to show it again.

#pragma once

#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QProcess>
#include <QRegularExpression>
#include <QStandardPaths>
#include <QStringList>
#include <QVersionNumber>

#include <functional>

#ifdef Q_OS_WIN
#include <windows.h>
#endif

static QString homeFolder()
{
    return QDir::homePath() + QStringLiteral("/.kdenlive-claude");
}

static QJsonObject readJson(const QString &file)
{
    QFile f(file);
    return f.open(QIODevice::ReadOnly) ? QJsonDocument::fromJson(f.readAll()).object() : QJsonObject();
}

static void quietly(QProcess &p)
{
#ifdef Q_OS_WIN
    p.setCreateProcessArgumentsModifier([](QProcess::CreateProcessArguments *a) { a->flags |= CREATE_NO_WINDOW; });
#else
    Q_UNUSED(p)
#endif
}

static QVersionNumber numberIn(const QString &text)
{
    static const QRegularExpression number(QStringLiteral("(\\d+)\\.(\\d+)\\.(\\d+)"));
    QVersionNumber last;
    for (auto it = number.globalMatch(text); it.hasNext();) {
        last = QVersionNumber::fromString(it.next().captured());
    }
    return last;
}

// Which Claude Code this is. Mostly the place it is kept in says so.
static QVersionNumber versionOf(const QString &exe)
{
    static QHash<QString, QVersionNumber> known;
    const QFileInfo f(exe);
    const QString key = exe + QString::number(f.lastModified().toMSecsSinceEpoch());
    if (known.contains(key)) {
        return known.value(key);
    }
    QVersionNumber v = numberIn(f.canonicalFilePath());
    if (v.isNull()) {
        // The installer copies the program out of a folder with one file for each version.
        const auto kept = QDir(QDir::homePath() + QStringLiteral("/.local/share/claude/versions")).entryInfoList(QDir::Files);
        for (const QFileInfo &k : kept) {
            if (k.size() == f.size()) {
                v = qMax(v, numberIn(k.fileName()));
            }
        }
    }
    if (v.isNull()) {
        QProcess p;
        quietly(p);
        QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
        env.remove(QStringLiteral("QT_PLUGIN_PATH"));
        env.remove(QStringLiteral("QT_QPA_GENERIC_PLUGINS"));
        p.setProcessEnvironment(env);
        p.start(exe, {QStringLiteral("--version")});
        if (p.waitForFinished(5000)) {
            v = numberIn(QString::fromUtf8(p.readAllStandardOutput()));
        } else {
            p.kill();
            p.waitForFinished(1000);
        }
    }
    known.insert(key, v);
    return v;
}

// The claude program. There can be several on one computer: the one that ran the chat, one that was
// installed by itself, and those inside Claude Desktop, which keeps its own up to date. An old one
// does not know the newest models, so the newest is the one to run.
static QString findClaude(const QString &known)
{
#ifdef Q_OS_WIN
    const QString exe = QStringLiteral("claude.exe");
#else
    const QString exe = QStringLiteral("claude");
#endif
    QStringList all{known, QDir::homePath() + QStringLiteral("/.local/bin/") + exe, QStandardPaths::findExecutable(exe)};
#ifdef Q_OS_WIN
    QStringList roots{qEnvironmentVariable("APPDATA") + QStringLiteral("/Claude/claude-code")};
    const QDir packages(qEnvironmentVariable("LOCALAPPDATA") + QStringLiteral("/Packages"));
    const auto store = packages.entryList({QStringLiteral("Claude_*")}, QDir::Dirs);
    for (const QString &p : store) {
        roots << packages.filePath(p) + QStringLiteral("/LocalCache/Roaming/Claude/claude-code");
    }
    for (const QString &r : std::as_const(roots)) {
        const auto versions = QDir(r).entryInfoList(QDir::Dirs | QDir::NoDotAndDotDot);
        for (const QFileInfo &v : versions) {
            all << v.filePath() + QStringLiteral("/claude.exe");
        }
    }
#endif
    QString best;
    QVersionNumber newest;
    for (const QString &f : std::as_const(all)) {
        const QFileInfo i(f);
        if (f.isEmpty() || !i.isFile() || !i.isExecutable()) {
            continue;
        }
        const QVersionNumber v = versionOf(f);
        if (best.isEmpty() || v > newest) {
            best = f;
            newest = v;
        }
    }
    return best;
}

class Claude : public QObject
{
public:
    std::function<void(const QJsonObject &)> heard;
    std::function<void(bool neverStarted, const QString &errors)> gone;

    ~Claude() override { stop(); }

    bool running() const { return m_process; }
    // Goes up with everything that is heard, and with every start.
    int signs() const { return m_signs; }

    void start(const QString &exe, const QStringList &args, const QString &folder)
    {
        stop();
        QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
        // Not for programs started from here: our own add-ons, and anything a Claude that started
        // Kdenlive left behind. This one is the user's own, with the user's own sign-in.
        env.remove(QStringLiteral("QT_PLUGIN_PATH"));
        env.remove(QStringLiteral("QT_QPA_GENERIC_PLUGINS"));
        for (const QString &k : env.keys()) {
            if (k.startsWith(QLatin1String("CLAUDE"), Qt::CaseInsensitive) && k.compare(QLatin1String("CLAUDE_CONFIG_DIR"), Qt::CaseInsensitive) != 0) {
                env.remove(k);
            }
        }
        // Its Kdenlive tools belong to this very window.
        env.insert(QStringLiteral("KDENLIVE_PANEL"), QString::number(QCoreApplication::applicationPid()));
        // Helpers then finish within the turn, so "done" means all of it is done. They still work side by side.
        env.insert(QStringLiteral("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"), QStringLiteral("1"));

        auto *p = new QProcess(this);
        p->setProcessEnvironment(env);
        p->setWorkingDirectory(folder);
        quietly(*p);
        QObject::connect(p, &QProcess::readyReadStandardOutput, this, [this, p]() {
            if (p == m_process) {
                read();
            }
        });
        QObject::connect(p, &QProcess::readyReadStandardError, this, [this, p]() { m_errors = (m_errors + p->readAllStandardError()).right(4000); });
        QObject::connect(p, &QProcess::errorOccurred, this, [this, p](QProcess::ProcessError e) {
            if (e == QProcess::FailedToStart && p == m_process) {
                left(true);
            }
        });
        QObject::connect(p, &QProcess::finished, this, [this, p]() {
            if (p == m_process) {
                read();
                if (p == m_process) {
                    left(false);
                }
            }
        });
        m_out.clear();
        m_errors.clear();
        m_asked.clear();
        ++m_signs;
        m_process = p;
        p->start(exe, args);
    }

    void stop()
    {
        QProcess *p = m_process;
        m_process = nullptr;
        m_asked.clear();
        if (!p) {
            return;
        }
        QObject::disconnect(p, nullptr, this, nullptr);
        p->closeWriteChannel();
        if (p->state() != QProcess::NotRunning && !p->waitForFinished(700)) {
            p->kill();
            p->waitForFinished(1000);
        }
        p->deleteLater();
    }

    // With an id Claude Code tells what becomes of the message (command_lifecycle).
    void say(const QJsonArray &content, const QString &id)
    {
        write({{QStringLiteral("type"), QStringLiteral("user")},
               {QStringLiteral("uuid"), id},
               {QStringLiteral("message"), QJsonObject{{QStringLiteral("role"), QStringLiteral("user")}, {QStringLiteral("content"), content}}},
               {QStringLiteral("parent_tool_use_id"), QJsonValue::Null},
               {QStringLiteral("session_id"), QString()}});
    }

    // Something about the session itself: its connectors, its model, stopping.
    void ask(const QJsonObject &request, const std::function<void(const QJsonObject &answer, const QString &error)> &then = nullptr)
    {
        const QString id = QStringLiteral("panel-%1").arg(++m_count);
        if (then) {
            m_asked.insert(id, then);
        }
        write({{QStringLiteral("type"), QStringLiteral("control_request")}, {QStringLiteral("request_id"), id}, {QStringLiteral("request"), request}});
    }

    void answer(const QString &id, const QJsonObject &response)
    {
        write({{QStringLiteral("type"), QStringLiteral("control_response")},
               {QStringLiteral("response"),
                QJsonObject{{QStringLiteral("subtype"), QStringLiteral("success")}, {QStringLiteral("request_id"), id}, {QStringLiteral("response"), response}}}});
    }

    void refuse(const QString &id, const QString &why)
    {
        write({{QStringLiteral("type"), QStringLiteral("control_response")},
               {QStringLiteral("response"),
                QJsonObject{{QStringLiteral("subtype"), QStringLiteral("error")}, {QStringLiteral("request_id"), id}, {QStringLiteral("error"), why}}}});
    }

private:
    QPointer<QProcess> m_process;
    QByteArray m_out;
    QByteArray m_errors;
    int m_count{0};
    int m_signs{0};
    QHash<QString, std::function<void(const QJsonObject &, const QString &)>> m_asked;

    void write(const QJsonObject &o)
    {
        if (m_process) {
            m_process->write(QJsonDocument(o).toJson(QJsonDocument::Compact) + '\n');
        }
    }

    void left(bool neverStarted)
    {
        QProcess *p = m_process;
        m_process = nullptr;
        m_asked.clear();
        p->deleteLater();
        if (gone) {
            gone(neverStarted, QString::fromUtf8(m_errors).trimmed());
        }
    }

    void read()
    {
        m_out += m_process->readAllStandardOutput();
        ++m_signs;
        qsizetype from = 0;
        qsizetype nl;
        while (m_process && (nl = m_out.indexOf('\n', from)) >= 0) {
            const QJsonObject o = QJsonDocument::fromJson(m_out.mid(from, nl - from)).object();
            from = nl + 1;
            if (o.value(QStringLiteral("type")).toString() == QLatin1String("control_response")) {
                const QJsonObject r = o.value(QStringLiteral("response")).toObject();
                if (const auto then = m_asked.take(r.value(QStringLiteral("request_id")).toString())) {
                    then(r.value(QStringLiteral("response")).toObject(), r.value(QStringLiteral("error")).toString());
                }
            } else if (!o.isEmpty() && heard) {
                heard(o);
            }
        }
        m_out.remove(0, from);
    }
};

// ---------------------------------------------------------------- chats on this computer

struct Said
{
    bool user{false};
    QString text;
    QList<QPair<QString, QJsonObject>> steps; // tools Claude used after saying this
};

static QString claudeFolder()
{
    const QString set = qEnvironmentVariable("CLAUDE_CONFIG_DIR");
    return set.isEmpty() ? QDir::homePath() + QStringLiteral("/.claude") : set;
}

static QString transcript(const QString &session)
{
    if (session.isEmpty() || session.contains(QLatin1Char('/')) || session.contains(QLatin1Char('\\'))) {
        return {};
    }
    const QDir all(claudeFolder() + QStringLiteral("/projects"));
    const auto folders = all.entryList(QDir::Dirs | QDir::NoDotAndDotDot);
    for (const QString &f : folders) {
        const QString file = all.filePath(f) + QLatin1Char('/') + session + QStringLiteral(".jsonl");
        if (QFileInfo::exists(file)) {
            return file;
        }
    }
    return {};
}

// What the user wrote, without what programs put beside it.
static QString plainWords(QString t)
{
    static const QRegularExpression aside(QStringLiteral("<(system-reminder|kdenlive-now|ide_[a-z_]+|command-[a-z]+|local-command-[a-z]+)[^>]*>.*?</\\1>"),
                                          QRegularExpression::DotMatchesEverythingOption);
    return t.remove(aside).trimmed();
}

// The last part of a chat, oldest first.
static QList<Said> readBack(const QString &file, int most)
{
    QFile f(file);
    if (!f.open(QIODevice::ReadOnly)) {
        return {};
    }
    const qint64 tail = 3 * 1024 * 1024;
    if (f.size() > tail) {
        f.seek(f.size() - tail);
        f.readLine();
    }
    QList<Said> all;
    while (!f.atEnd()) {
        const QByteArray line = f.readLine();
        if (line.size() > 2 * 1024 * 1024 || !(line.contains("\"type\":\"user\"") || line.contains("\"type\":\"assistant\"") || line.contains("queued_command"))) {
            continue;
        }
        const QJsonObject o = QJsonDocument::fromJson(line).object();
        if (o.value(QStringLiteral("isSidechain")).toBool() || o.value(QStringLiteral("isMeta")).toBool()) {
            continue;
        }
        const QJsonObject extra = o.value(QStringLiteral("attachment")).toObject();
        const bool queued = extra.value(QStringLiteral("type")).toString() == QLatin1String("queued_command");
        const QString type = queued ? QStringLiteral("user") : o.value(QStringLiteral("type")).toString();
        const QJsonValue content = queued ? extra.value(QStringLiteral("prompt")) : o.value(QStringLiteral("message")).toObject().value(QStringLiteral("content"));
        QStringList texts;
        if (content.isString()) {
            texts << content.toString();
        }
        const auto blocks = content.toArray();
        for (const QJsonValue &v : blocks) {
            const QJsonObject b = v.toObject();
            const QString kind = b.value(QStringLiteral("type")).toString();
            if (kind == QLatin1String("text")) {
                texts << b.value(QStringLiteral("text")).toString();
            } else if (kind == QLatin1String("tool_use") && type == QLatin1String("assistant")) {
                if (!texts.isEmpty() || all.isEmpty() || all.last().user) {
                    all << Said{false, texts.join(QStringLiteral("\n\n")), {}};
                    texts.clear();
                }
                all.last().steps << qMakePair(b.value(QStringLiteral("name")).toString(), b.value(QStringLiteral("input")).toObject());
            }
        }
        const bool user = type == QLatin1String("user");
        const QString text = user ? plainWords(texts.join(QStringLiteral("\n\n"))) : texts.join(QStringLiteral("\n\n")).trimmed();
        if (!text.isEmpty()) {
            all << Said{user, text, {}};
        }
    }
    return all.size() > most ? all.mid(all.size() - most) : all;
}
