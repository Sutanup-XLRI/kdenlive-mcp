// SPDX-License-Identifier: GPL-3.0-or-later
//
// The Claude chat inside Kdenlive: a panel docked beside the timeline.
//
// It is a second Qt "generic" plugin next to the bridge, and separate on purpose: if the panel
// cannot load, the bridge and the chat in Claude Desktop still work.
//
// The panel holds no Claude of its own. It runs the user's own installed Claude Code, signed in
// by the user, and talks to it over its streaming JSON interface. Claude edits through the same
// MCP server as Claude Desktop does. What it needs to know (where that server is, and which chat
// Kdenlive was opened from) is in ~/.kdenlive-claude/panel.json, written by the MCP server.

#include "crew.h"

#include <QAction>
#include <QApplication>
#include <QDateTime>
#include <QDir>
#include <QDockWidget>
#include <QFile>
#include <QFileInfo>
#include <QFrame>
#include <QGenericPlugin>
#include <QHBoxLayout>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QKeyEvent>
#include <QLabel>
#include <QMainWindow>
#include <QPlainTextEdit>
#include <QPointer>
#include <QProcess>
#include <QPushButton>
#include <QScrollArea>
#include <QScrollBar>
#include <QStandardPaths>
#include <QTimer>
#include <QToolBar>
#include <QToolButton>
#include <QVBoxLayout>

#include <functional>
#include <memory>

#ifdef Q_OS_WIN
#include <windows.h>
#endif

static const char *ACCENT = "#d97757";
static const char *SERVER = "mcp__kdenlive__";

static QString homeFolder()
{
    return QDir::homePath() + s("/.kdenlive-claude");
}

static QJsonObject readJson(const QString &file)
{
    QFile f(file);
    return f.open(QIODevice::ReadOnly) ? QJsonDocument::fromJson(f.readAll()).object() : QJsonObject();
}

// The claude program: the one that ran the chat, a normal install, or the one inside Claude Desktop.
static QString findClaude(const QString &known)
{
    if (!known.isEmpty() && QFileInfo(known).isExecutable()) {
        return known;
    }
#ifdef Q_OS_WIN
    const QString exe = s("claude.exe");
#else
    const QString exe = s("claude");
#endif
    const QString own = QDir::homePath() + s("/.local/bin/") + exe;
    if (QFileInfo(own).isExecutable()) {
        return own;
    }
    const QString onPath = QStandardPaths::findExecutable(exe);
    if (!onPath.isEmpty()) {
        return onPath;
    }
#ifdef Q_OS_WIN
    QStringList roots{qEnvironmentVariable("APPDATA") + s("/Claude/claude-code")};
    const QDir packages(qEnvironmentVariable("LOCALAPPDATA") + s("/Packages"));
    const auto store = packages.entryList({s("Claude_*")}, QDir::Dirs);
    for (const QString &p : store) {
        roots << packages.filePath(p) + s("/LocalCache/Roaming/Claude/claude-code");
    }
    QFileInfo best;
    for (const QString &r : std::as_const(roots)) {
        const auto versions = QDir(r).entryInfoList(QDir::Dirs | QDir::NoDotAndDotDot);
        for (const QFileInfo &v : versions) {
            const QFileInfo f(v.filePath() + s("/claude.exe"));
            if (f.isExecutable() && (!best.exists() || f.lastModified() > best.lastModified())) {
                best = f;
            }
        }
    }
    if (best.exists()) {
        return best.filePath();
    }
#endif
    return {};
}

// The helpers Claude can share a bigger job between. They all work in the same open project.
static QByteArray helpers()
{
    const QString common = s("You are one of several helpers working at the same time in the project the user has open in Kdenlive. "
                             "Read the timeline first. Do only the part you were given and leave everything else alone: other helpers are editing too. "
                             "Pass agent:\"%1\" with every edit and graphic, so the user sees who changed what. "
                             "Clip numbers change, so read the timeline again if one is not found. "
                             "Finish with one or two sentences on what you changed. ");
    const auto helper = [&common](const char *name, const char *when, const char *how, const char *model) {
        QJsonObject o{{s("description"), s(when)},
                      {s("prompt"), common.arg(s(name)) + s(how)},
                      {s("tools"), QJsonArray{s("mcp__kdenlive__timeline"), s("mcp__kdenlive__edit"), s("mcp__kdenlive__look"), s("mcp__kdenlive__graphic"),
                                              s("mcp__kdenlive__kdenlive"), s("Read"), s("Glob"), s("Grep")}}};
        if (model) {
            o.insert(s("model"), s(model));
        }
        return o;
    };
    return QJsonDocument(QJsonObject{
                             {s("cuts"), helper("Cuts", "Cutting, trimming, ordering and closing gaps in one part of the timeline.",
                                                "Your work is cutting: keep picture and sound together, and cut on whole phrases.", "sonnet")},
                             {s("motion"), helper("Motion", "Titles, zooms, transitions, movement and motion graphics.",
                                                  "Your work is movement: use Kdenlive's own keyframes and titles before drawing a graphic, and look at the result.", nullptr)},
                             {s("sound"), helper("Sound", "Volume, fades, music under speech and other work on the audio tracks.",
                                                 "Your work is sound: touch only audio tracks and the sound of clips.", "sonnet")},
                             {s("colour"), helper("Colour", "Colour correction and matching the look of clips.",
                                                  "Your work is colour: compare pictures before and after, and keep skin natural.", nullptr)},
                         })
        .toJson(QJsonDocument::Compact);
}

// ---------------------------------------------------------------- pieces of the conversation

class Input : public QPlainTextEdit
{
public:
    std::function<void()> submit;
    explicit Input(QWidget *parent)
        : QPlainTextEdit(parent)
    {
        setTabChangesFocus(true);
        setPlaceholderText(s("Tell Claude what to change…"));
        fit();
        QObject::connect(this, &QPlainTextEdit::textChanged, this, [this]() { fit(); });
    }

protected:
    // Kdenlive's one-key shortcuts (space, x, i, o, delete…) must not fire while typing here.
    bool event(QEvent *e) override
    {
        if (e->type() == QEvent::ShortcutOverride) {
            const auto mods = static_cast<QKeyEvent *>(e)->modifiers() & ~(Qt::ShiftModifier | Qt::KeypadModifier);
            if (mods == Qt::NoModifier) {
                e->accept();
                return true;
            }
        }
        return QPlainTextEdit::event(e);
    }

    void keyPressEvent(QKeyEvent *e) override
    {
        if ((e->key() == Qt::Key_Return || e->key() == Qt::Key_Enter) && !(e->modifiers() & Qt::ShiftModifier)) {
            submit();
            return;
        }
        QPlainTextEdit::keyPressEvent(e);
    }

private:
    void fit()
    {
        const int lines = qBound(2, int(document()->size().height()), 7);
        setFixedHeight(lines * fontMetrics().lineSpacing() + 14);
    }
};

struct Row
{
    QPointer<QLabel> dot;
    QPointer<QLabel> text;
    QString name;
    bool done{false};
};

static QLabel *label(const QString &text, QWidget *parent, Qt::TextFormat format = Qt::PlainText)
{
    auto *l = new QLabel(parent);
    l->setTextFormat(format);
    l->setWordWrap(true);
    l->setTextInteractionFlags(Qt::TextBrowserInteraction);
    l->setOpenExternalLinks(true);
    l->setMinimumWidth(40);
    l->setText(text);
    return l;
}

static QString elide(QString t, int n)
{
    t = t.simplified();
    return t.size() > n ? t.left(n - 1) + QChar(0x2026) : t;
}

// What a tool call does, in the user's words.
static QString describe(const QString &tool, const QJsonObject &in)
{
    if (!tool.startsWith(s(SERVER))) {
        if (tool == s("Read")) {
            return s("Reading ") + QFileInfo(in.value(s("file_path")).toString()).fileName();
        }
        return tool == s("Glob") || tool == s("Grep") ? s("Looking for files") : s("Working");
    }
    const QString t = tool.mid(int(qstrlen(SERVER)));
    if (t == s("timeline")) {
        return s("Reading the timeline");
    }
    if (t == s("look")) {
        return s("Looking at the picture");
    }
    if (t == s("graphic")) {
        return s("Drawing ") + elide(in.value(s("name")).toString(s("a graphic")), 60);
    }
    if (t == s("edit")) {
        const QString l = in.value(s("label")).toString();
        return l.isEmpty() ? s("Editing the timeline") : elide(l, 80);
    }
    if (t == s("kdenlive")) {
        const QString d = in.value(s("do")).toString();
        static const QHash<QString, QString> words{{s("save"), s("Saving the project")},      {s("undo"), s("Undoing")},
                                                   {s("redo"), s("Redoing")},                 {s("render"), s("Rendering a test section")},
                                                   {s("import"), s("Adding files to the bin")}, {s("open"), s("Opening a project")},
                                                   {s("find"), s("Looking up an effect")}};
        return words.value(d, s("Checking Kdenlive"));
    }
    return s("Using a Kdenlive command");
}

// ---------------------------------------------------------------- the panel

class Panel : public QWidget
{
public:
    Panel()
    {
        auto *column = new QVBoxLayout(this);
        column->setContentsMargins(8, 6, 8, 8);
        column->setSpacing(6);

        auto *top = new QHBoxLayout;
        m_source = new QLabel(this);
        m_source->setTextFormat(Qt::PlainText);
        m_source->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);
        dim(m_source);
        top->addWidget(m_source, 1);
        m_new = new QToolButton(this);
        m_new->setText(s("New chat"));
        m_new->setAutoRaise(true);
        m_new->setToolTip(s("Start afresh. A short chat also uses less of your plan."));
        QObject::connect(m_new, &QToolButton::clicked, this, [this]() { startAfresh(); });
        top->addWidget(m_new);
        column->addLayout(top);

        m_scroll = new QScrollArea(this);
        m_scroll->setWidgetResizable(true);
        m_scroll->setFrameShape(QFrame::NoFrame);
        m_scroll->setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
        QObject::connect(m_scroll->verticalScrollBar(), &QScrollBar::rangeChanged, this, [this](int, int max) {
            if (m_follow) {
                m_scroll->verticalScrollBar()->setValue(max);
            }
        });
        QObject::connect(m_scroll->verticalScrollBar(), &QScrollBar::actionTriggered, this, [this]() {
            const auto *b = m_scroll->verticalScrollBar();
            m_follow = b->sliderPosition() >= b->maximum() - 24;
        });
        column->addWidget(m_scroll, 1);

        m_status = new QLabel(this);
        m_status->setTextFormat(Qt::PlainText);
        m_status->setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);
        dim(m_status);
        column->addWidget(m_status);

        auto *bottom = new QHBoxLayout;
        m_input = new Input(this);
        m_input->setObjectName(s("claude_chat_input"));
        m_input->submit = [this]() { submit(); };
        bottom->addWidget(m_input, 1);
        auto *buttons = new QVBoxLayout;
        m_send = new QPushButton(s("Send"), this);
        m_send->setObjectName(s("claude_chat_send"));
        QObject::connect(m_send, &QPushButton::clicked, this, [this]() { submit(); });
        m_stop = new QPushButton(s("Stop"), this);
        m_stop->setObjectName(s("claude_chat_stop"));
        QObject::connect(m_stop, &QPushButton::clicked, this, [this]() { interrupt(); });
        buttons->addWidget(m_send);
        buttons->addWidget(m_stop);
        buttons->addStretch();
        bottom->addLayout(buttons);
        column->addLayout(bottom);

        m_handover.setInterval(1500);
        QObject::connect(&m_handover, &QTimer::timeout, this, [this]() { adopt(); });
        m_handover.start();
        clear();
        adopt();
        setBusy(false);
    }

    ~Panel() override { end(); }

    void focusInput() { m_input->setFocus(); }

private:
    QLabel *m_source;
    QLabel *m_status;
    QToolButton *m_new;
    QScrollArea *m_scroll;
    QVBoxLayout *m_log{nullptr};
    Input *m_input;
    QPushButton *m_send;
    QPushButton *m_stop;
    QTimer m_handover;

    QPointer<QProcess> m_claude;
    QByteArray m_out;
    QByteArray m_errors;
    QString m_from;    // the chat to carry on from, until this panel has its own
    QString m_session; // this panel's own chat
    qint64 m_adopted{0};
    QStringList m_unanswered; // sent, and no answer started yet: sent again if carrying on fails
    bool m_follow{true};
    bool m_busy{false};
    bool m_talked{false};
    bool m_answered{false}; // this process has produced something
    int m_request{0};
    QPointer<QLabel> m_reply; // the answer now being written
    QString m_replyText;
    QHash<QString, Row> m_agents;    // by the id of the call that started the helper
    QHash<QString, Row> m_edits;     // by the id of the edit
    QHash<QString, QPointer<QFrame>> m_questions; // by request id

    static void dim(QWidget *w)
    {
        QPalette p = w->palette();
        QColor c = p.color(QPalette::WindowText);
        c.setAlpha(150);
        p.setColor(QPalette::WindowText, c);
        w->setPalette(p);
    }

    // ---- the log

    void clear()
    {
        auto *page = new QWidget;
        m_log = new QVBoxLayout(page);
        m_log->setContentsMargins(0, 0, 6, 0);
        m_log->setSpacing(8);
        m_log->addStretch();
        m_scroll->setWidget(page);
        m_agents.clear();
        m_edits.clear();
        m_questions.clear();
        m_reply = nullptr;
        m_follow = true;
        QLabel *hint = label(s("Say what you want changed. Put the playhead somewhere or select a clip to say “here” or “this one”. "
                               "Every change appears at once, and Ctrl+Z on the timeline takes it back."), page);
        dim(hint);
        add(hint);
    }

    void add(QWidget *w) { m_log->insertWidget(m_log->count() - 1, w); }

    void note(const QString &text, const QString &button = QString(), const std::function<void()> &action = nullptr)
    {
        auto *box = new QFrame;
        box->setObjectName(s("claude_note"));
        box->setStyleSheet(s("#claude_note { border: 1px solid %1; border-radius: 6px; }").arg(s(ACCENT)));
        auto *c = new QVBoxLayout(box);
        c->addWidget(label(text, box));
        if (action) {
            auto *b = new QPushButton(button, box);
            QObject::connect(b, &QPushButton::clicked, this, action);
            c->addWidget(b, 0, Qt::AlignLeft);
        }
        add(box);
    }

    void userSaid(const QString &text)
    {
        auto *box = new QFrame;
        box->setObjectName(s("claude_user"));
        box->setStyleSheet(s("#claude_user { background: rgba(217,119,87,45); border-radius: 8px; }"));
        auto *c = new QVBoxLayout(box);
        c->setContentsMargins(10, 7, 10, 7);
        c->addWidget(label(text, box));
        add(box);
        m_follow = true;
        m_scroll->verticalScrollBar()->setValue(m_scroll->verticalScrollBar()->maximum());
    }

    void replyPiece(const QString &text)
    {
        if (!m_reply) {
            m_replyText.clear();
            m_reply = label(QString(), nullptr, Qt::MarkdownText);
            add(m_reply);
        }
        m_replyText += text;
        m_reply->setText(m_replyText);
    }

    Row row(const QString &name, const QString &text, const QColor &color)
    {
        auto *line = new QWidget;
        auto *h = new QHBoxLayout(line);
        h->setContentsMargins(0, 0, 0, 0);
        h->setSpacing(6);
        Row r;
        r.name = name;
        r.dot = new QLabel(s("●"), line);
        r.dot->setStyleSheet(s("color: %1").arg(color.name()));
        h->addWidget(r.dot, 0, Qt::AlignTop);
        r.text = label(QString(), line);
        h->addWidget(r.text, 1);
        add(line);
        say(r, text);
        return r;
    }

    static void say(const Row &r, const QString &text)
    {
        if (r.text) {
            r.text->setText(r.name.isEmpty() ? text : r.name + s(": ") + text);
        }
    }

    static void finish(Row &r, bool ok, const QString &text = QString())
    {
        r.done = true;
        if (r.dot) {
            r.dot->setText(ok ? s("✓") : s("✕"));
        }
        if (!text.isEmpty()) {
            say(r, text);
        }
    }

    // The same colours as the name tags the bridge shows on the timeline.
    static QColor colorFor(const QString &who)
    {
        static const QColor palette[] = {QColor(0x4C, 0xC3, 0x5A), QColor(0xF0, 0xA0, 0x30), QColor(0x9B, 0x6D, 0xF2),
                                         QColor(0x2F, 0xB8, 0xC4), QColor(0xE8, 0x5D, 0x9A), QColor(0x5B, 0x9B, 0xF5)};
        uint h = 0;
        for (const QChar c : who) {
            h = h * 31 + c.toLower().unicode();
        }
        return palette[h % 6];
    }

    void setBusy(bool on, const QString &what = QString())
    {
        m_busy = on;
        m_stop->setVisible(on);
        m_status->setText(on ? (what.isEmpty() ? s("Claude is thinking…") : what + s("…")) : QString());
    }

    // ---- which chat this is

    // Take over from the chat that opened Kdenlive, unless the user is already talking here.
    void adopt()
    {
        const QFileInfo f(homeFolder() + s("/panel.json"));
        const qint64 at = f.exists() ? f.lastModified().toMSecsSinceEpoch() : 0;
        if (at == m_adopted || m_talked) {
            return;
        }
        m_adopted = at;
        const QJsonObject j = readJson(f.filePath());
        // Left from another day's Kdenlive: that chat did not open this window.
        const bool fresh = QDateTime::currentMSecsSinceEpoch() - at < 10 * 60 * 1000;
        m_from = fresh ? j.value(s("session")).toString() : QString();
        showSource();
    }

    void showSource()
    {
        m_source->setText(m_from.isEmpty() ? s("New chat") : s("Carrying on from your Claude chat"));
        m_source->setToolTip(m_from.isEmpty() ? QString()
                                              : s("Claude knows what you said in the chat that opened Kdenlive. What you write here stays here."));
    }

    void startAfresh()
    {
        end();
        m_from.clear();
        m_session.clear();
        m_unanswered.clear();
        m_talked = true;
        clear();
        showSource();
        setBusy(false);
        focusInput();
    }

    // ---- Claude itself

    void submit()
    {
        const QString text = m_input->toPlainText().trimmed();
        if (text.isEmpty()) {
            return;
        }
        if (!m_claude && !begin()) {
            return; // the text stays, to send again
        }
        m_input->clear();
        m_talked = true;
        userSaid(text);
        m_unanswered << text;
        m_reply = nullptr;
        tell(text);
        setBusy(true);
    }

    void tell(const QString &text)
    {
        write({{s("type"), s("user")},
               {s("message"), QJsonObject{{s("role"), s("user")}, {s("content"), QJsonArray{QJsonObject{{s("type"), s("text")}, {s("text"), text}}}}}},
               {s("parent_tool_use_id"), QJsonValue::Null},
               {s("session_id"), QString()}});
    }

    void write(const QJsonObject &o)
    {
        if (m_claude) {
            m_claude->write(QJsonDocument(o).toJson(QJsonDocument::Compact) + '\n');
        }
    }

    bool begin()
    {
        const QJsonObject j = readJson(homeFolder() + s("/panel.json"));
        const QString exe = findClaude(j.value(s("claude")).toString());
        if (exe.isEmpty()) {
            note(s("Claude Code was not found on this computer. The panel uses it to run Claude on your own account. "
                   "Install it from claude.com/claude-code, then send your message again."));
            return false;
        }
        const QJsonObject server = j.value(s("server")).toObject();
        if (server.isEmpty()) {
            note(s("The panel is not set up yet. In Claude Desktop, ask Claude to open Kdenlive once, then send your message again."));
            return false;
        }
        const QString room = homeFolder() + s("/chat");
        QDir().mkpath(room);
        const QJsonObject config{{s("mcpServers"), QJsonObject{{s("kdenlive"), server}}}};
        QStringList args{s("-p"),
                         s("--input-format"), s("stream-json"),
                         s("--output-format"), s("stream-json"),
                         s("--verbose"),
                         s("--include-partial-messages"),
                         s("--permission-prompt-tool"), s("stdio"),
                         s("--strict-mcp-config"),
                         s("--mcp-config"), QString::fromUtf8(QJsonDocument(config).toJson(QJsonDocument::Compact)),
                         s("--agents"), QString::fromUtf8(helpers()),
                         s("--tools"), s("Agent,Read,Glob,Grep"),
                         s("--allowedTools"), s("Agent,mcp__kdenlive__timeline,mcp__kdenlive__edit,mcp__kdenlive__look,mcp__kdenlive__graphic,mcp__kdenlive__kdenlive"),
                         s("--permission-mode"), s("default")};
        const QString folder = j.value(s("folder")).toString();
        if (!folder.isEmpty() && QFileInfo(folder).isDir()) {
            args << s("--add-dir") << folder;
        }
        if (!m_session.isEmpty()) {
            args << s("--resume") << m_session;
        } else if (!m_from.isEmpty()) {
            // A copy: two programs writing one chat would lose messages.
            args << s("--resume") << m_from << s("--fork-session");
        }

        QProcessEnvironment env = QProcessEnvironment::systemEnvironment();
        // Not for programs started from here: our own plugins, and marks of a Claude that started Kdenlive.
        for (const char *k : {"QT_PLUGIN_PATH", "QT_QPA_GENERIC_PLUGINS", "CLAUDECODE", "CLAUDE_CODE_SESSION_ID", "CLAUDE_CODE_ENTRYPOINT", "CLAUDE_CODE_CHILD_SESSION"}) {
            env.remove(s(k));
        }
        env.insert(s("KDENLIVE_PANEL"), s("1"));
        // Helpers then finish within the turn, so "done" means all of it is done. They still work side by side.
        env.insert(s("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS"), s("1"));

        auto *p = new QProcess(this);
        p->setProcessEnvironment(env);
        p->setWorkingDirectory(room);
#ifdef Q_OS_WIN
        p->setCreateProcessArgumentsModifier([](QProcess::CreateProcessArguments *a) { a->flags |= CREATE_NO_WINDOW; });
#endif
        QObject::connect(p, &QProcess::readyReadStandardOutput, this, [this, p]() {
            if (p == m_claude) {
                read();
            }
        });
        QObject::connect(p, &QProcess::readyReadStandardError, this, [this, p]() { m_errors = (m_errors + p->readAllStandardError()).right(4000); });
        QObject::connect(p, &QProcess::errorOccurred, this, [this, p](QProcess::ProcessError e) {
            if (e == QProcess::FailedToStart && p == m_claude) {
                stopped(true);
            }
        });
        QObject::connect(p, &QProcess::finished, this, [this, p]() {
            if (p == m_claude) {
                read();
                stopped(false);
            }
        });
        m_out.clear();
        m_errors.clear();
        m_answered = false;
        m_claude = p;
        p->start(exe, args);
        return m_claude;
    }

    void end()
    {
        QProcess *p = m_claude;
        m_claude = nullptr;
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

    void interrupt()
    {
        if (!m_claude) {
            return;
        }
        for (const QString &id : m_questions.keys()) {
            answer(id, QJsonObject(), false);
        }
        write({{s("type"), s("control_request")},
               {s("request_id"), s("stop-%1").arg(++m_request)},
               {s("request"), QJsonObject{{s("subtype"), s("interrupt")}}}});
        m_status->setText(s("Stopping…"));
    }

    // The process has gone. While a message waits for its answer, that needs an explanation.
    void stopped(bool neverStarted)
    {
        const QPointer<QProcess> p = m_claude;
        m_claude = nullptr;
        if (p) {
            p->deleteLater();
        }
        const bool waiting = m_busy;
        setBusy(false);
        closeRows(false);
        if (!waiting) {
            return; // the next message starts it again, in the same chat
        }
        if (neverStarted) {
            note(s("Claude Code could not be started."));
            return;
        }
        if (!m_answered && m_session.isEmpty() && !m_from.isEmpty()) {
            anew();
            return;
        }
        explain(QString::fromUtf8(m_errors).trimmed());
    }

    // The earlier chat cannot be carried on (deleted, or kept somewhere else): say so and go on without it.
    void anew()
    {
        end();
        m_from.clear();
        showSource();
        note(s("Your earlier Claude chat could not be opened here, so this is a new one. Claude can still see the project."));
        const QStringList again = m_unanswered;
        if (begin()) {
            for (const QString &t : again) {
                tell(t);
            }
            setBusy(true);
        }
    }

    void explain(const QString &error)
    {
        const QString e = error.toLower();
        if (e.contains(s("/login")) || e.contains(s("not logged in")) || e.contains(s("authenticat")) || e.contains(s("oauth"))) {
            end(); // it would keep the old sign-in
            note(s("Claude Code needs you to sign in once. A window opens and your browser asks you to confirm; then send your message again."), s("Sign in"),
                 [this]() { signIn(); });
        } else {
            note(error.isEmpty() ? s("Claude stopped unexpectedly. Send your message again to go on.") : s("Claude stopped: ") + elide(error, 500));
        }
    }

    void signIn()
    {
        const QString exe = findClaude(readJson(homeFolder() + s("/panel.json")).value(s("claude")).toString());
#ifdef Q_OS_WIN
        QProcess p;
        p.setProgram(exe);
        p.setArguments({s("auth"), s("login")});
        p.setCreateProcessArgumentsModifier([](QProcess::CreateProcessArguments *a) {
            a->flags |= CREATE_NEW_CONSOLE;
            a->startupInfo->dwFlags &= ~STARTF_USESTDHANDLES;
        });
        p.startDetached();
#else
        QProcess::startDetached(exe, {s("auth"), s("login")});
#endif
    }

    // ---- what Claude Code sends

    void read()
    {
        m_out += m_claude->readAllStandardOutput();
        qsizetype nl;
        while (m_claude && (nl = m_out.indexOf('\n')) >= 0) {
            const QByteArray line = m_out.left(nl);
            m_out.remove(0, nl + 1);
            const QJsonObject o = QJsonDocument::fromJson(line).object();
            if (!o.isEmpty()) {
                handle(o);
            }
        }
    }

    void handle(const QJsonObject &o)
    {
        const QString type = o.value(s("type")).toString();
        const QString parent = o.value(s("parent_tool_use_id")).toString();
        if (type == s("system") && o.value(s("subtype")).toString() == s("init")) {
            const auto servers = o.value(s("mcp_servers")).toArray();
            for (const QJsonValue &v : servers) {
                if (v.toObject().value(s("name")).toString() == s("kdenlive") && v.toObject().value(s("status")).toString() == s("failed")) {
                    note(s("Claude is here, but its Kdenlive tools did not start. Installing Node.js from nodejs.org usually solves this; "
                           "then ask Claude Desktop to open Kdenlive again."));
                }
            }
        } else if (type == s("stream_event") && parent.isEmpty()) {
            const QJsonObject e = o.value(s("event")).toObject();
            const QString kind = e.value(s("type")).toString();
            if (kind == s("content_block_start") && e.value(s("content_block")).toObject().value(s("type")).toString() == s("text")) {
                m_reply = nullptr;
            } else if (kind == s("content_block_delta") && e.value(s("delta")).toObject().value(s("type")).toString() == s("text_delta")) {
                begun();
                replyPiece(e.value(s("delta")).toObject().value(s("text")).toString());
            }
        } else if (type == s("assistant")) {
            const auto blocks = o.value(s("message")).toObject().value(s("content")).toArray();
            for (const QJsonValue &b : blocks) {
                if (b.toObject().value(s("type")).toString() == s("tool_use")) {
                    begun();
                    using_(b.toObject(), parent);
                }
            }
        } else if (type == s("user")) {
            const QJsonValue content = o.value(s("message")).toObject().value(s("content"));
            const auto blocks = content.toArray();
            for (const QJsonValue &b : blocks) {
                if (b.toObject().value(s("type")).toString() == s("tool_result")) {
                    used(b.toObject());
                }
            }
        } else if (type == s("control_request")) {
            ask(o);
        } else if (type == s("control_cancel_request")) {
            withdraw(o.value(s("request_id")).toString());
        } else if (type == s("result")) {
            result(o);
        }
    }

    void begun()
    {
        m_answered = true;
        m_unanswered.clear();
    }

    void using_(const QJsonObject &call, const QString &parent)
    {
        const QString tool = call.value(s("name")).toString();
        const QString id = call.value(s("id")).toString();
        const QJsonObject in = call.value(s("input")).toObject();
        if (tool == s("Agent") || tool == s("Task")) {
            if (parent.isEmpty()) {
                QString name = in.value(s("subagent_type")).toString();
                name = name.isEmpty() ? s("Helper") : name.left(1).toUpper() + name.mid(1);
                m_agents.insert(id, row(name, elide(in.value(s("description")).toString(), 80), colorFor(name)));
                m_status->setText(s("Helpers are working…"));
            }
            return;
        }
        const QString what = describe(tool, in);
        if (m_agents.contains(parent)) {
            say(m_agents.value(parent), what);
        } else {
            m_status->setText(what + s("…"));
            // Only changes stay in the log; looking and reading come and go in the status line.
            if (tool == s(SERVER) + s("edit") || tool == s(SERVER) + s("graphic")) {
                m_edits.insert(id, row(QString(), what, QColor(s(ACCENT))));
                m_reply = nullptr;
            }
        }
    }

    void used(const QJsonObject &r)
    {
        const QString id = r.value(s("tool_use_id")).toString();
        const bool ok = !r.value(s("is_error")).toBool();
        if (m_agents.contains(id)) {
            QString text = r.value(s("content")).toString();
            const auto parts = r.value(s("content")).toArray();
            for (const QJsonValue &p : parts) {
                if (text.isEmpty()) {
                    text = p.toObject().value(s("text")).toString();
                }
            }
            finish(m_agents[id], ok, elide(text, 220));
        } else if (m_edits.contains(id)) {
            Row &e = m_edits[id];
            finish(e, ok, ok || !e.text ? QString() : e.text->text() + s(" (not done; nothing was changed)"));
        } else {
            return;
        }
        m_status->setText(s("Claude is thinking…"));
    }

    void closeRows(bool ok)
    {
        for (QHash<QString, Row> *rows : {&m_agents, &m_edits}) {
            for (Row &r : *rows) {
                if (!r.done) {
                    finish(r, ok, ok ? QString() : (r.name.isEmpty() ? (r.text ? r.text->text() + s(" (stopped)") : QString()) : s("stopped")));
                }
            }
        }
        for (const QString &id : m_questions.keys()) {
            withdraw(id);
        }
    }

    void result(const QJsonObject &o)
    {
        const bool bad = o.value(s("is_error")).toBool();
        QString text = o.value(s("result")).toString();
        if (text.isEmpty()) {
            const auto errors = o.value(s("errors")).toArray();
            for (const QJsonValue &e : errors) {
                text += e.toString() + QLatin1Char(' ');
            }
        }
        const bool stoppedByUser = m_status->text() == s("Stopping…");
        if (bad && !stoppedByUser && !m_answered && m_session.isEmpty() && !m_from.isEmpty() && text.contains(s("No conversation found"))) {
            anew();
            return;
        }
        const QString session = o.value(s("session_id")).toString();
        if (!session.isEmpty() && !(bad && !m_answered)) {
            m_session = session;
        }
        closeRows(!bad && !stoppedByUser);
        m_reply = nullptr;
        m_unanswered.clear();
        setBusy(false);
        if (stoppedByUser) {
            QLabel *l = label(s("Stopped."), nullptr);
            dim(l);
            add(l);
        } else if (bad) {
            explain(text.trimmed());
        }
    }

    // ---- questions: Claude wants to do something it may not do by itself

    void ask(const QJsonObject &o)
    {
        const QString id = o.value(s("request_id")).toString();
        const QJsonObject rq = o.value(s("request")).toObject();
        if (rq.value(s("subtype")).toString() != s("can_use_tool")) {
            write({{s("type"), s("control_response")},
                   {s("response"), QJsonObject{{s("subtype"), s("error")}, {s("request_id"), id}, {s("error"), s("Not supported by the Kdenlive panel.")}}}});
            return;
        }
        const QString tool = rq.value(s("tool_name")).toString();
        const QJsonObject in = rq.value(s("input")).toObject();
        QString what;
        if (tool == s(SERVER) + s("advanced")) {
            what = s("Claude wants to use a Kdenlive command directly:");
        } else if (tool == s("Read")) {
            what = s("Claude wants to read a file:");
        } else {
            what = s("Claude wants to use %1:").arg(tool);
        }
        auto *box = new QFrame;
        box->setObjectName(s("claude_question"));
        box->setStyleSheet(s("#claude_question { border: 1px solid %1; border-radius: 6px; }").arg(s(ACCENT)));
        auto *c = new QVBoxLayout(box);
        c->addWidget(label(what, box));
        const QString details = tool == s("Read") ? in.value(s("file_path")).toString() : QString::fromUtf8(QJsonDocument(in).toJson(QJsonDocument::Compact));
        QLabel *d = label(details.left(1500), box);
        dim(d);
        c->addWidget(d);
        auto *h = new QHBoxLayout;
        auto *yes = new QPushButton(s("Allow"), box);
        auto *no = new QPushButton(s("Don't allow"), box);
        yes->setObjectName(s("claude_allow"));
        QObject::connect(yes, &QPushButton::clicked, this, [this, id, in]() { answer(id, in, true); });
        QObject::connect(no, &QPushButton::clicked, this, [this, id, in]() { answer(id, in, false); });
        h->addWidget(yes);
        h->addWidget(no);
        h->addStretch();
        c->addLayout(h);
        add(box);
        m_questions.insert(id, box);
        m_status->setText(s("Waiting for your answer…"));
        m_follow = true;
    }

    void answer(const QString &id, const QJsonObject &input, bool yes)
    {
        const QJsonObject decision = yes ? QJsonObject{{s("behavior"), s("allow")}, {s("updatedInput"), input}}
                                         : QJsonObject{{s("behavior"), s("deny")}, {s("message"), s("The user did not allow this.")}};
        write({{s("type"), s("control_response")},
               {s("response"), QJsonObject{{s("subtype"), s("success")}, {s("request_id"), id}, {s("response"), decision}}}});
        withdraw(id);
        m_status->setText(s("Claude is thinking…"));
    }

    void withdraw(const QString &id)
    {
        if (QFrame *f = m_questions.take(id)) {
            f->hide();
            f->deleteLater();
        }
    }
};

// ---------------------------------------------------------------- putting it into the window

class PanelHost : public QObject
{
public:
    PanelHost()
    {
        m_poll.setInterval(300);
        QObject::connect(&m_poll, &QTimer::timeout, this, [this]() { attach(); });
        m_poll.start();
    }

private:
    QTimer m_poll;
    int m_waited{0};
    QPointer<QDockWidget> m_dock;
    QPointer<Crew> m_crew;

    void attach()
    {
        QMainWindow *w = mainWindow();
        if (!w || !w->isVisible()) {
            return;
        }
        // The bridge puts its button in first; ours goes beside it.
        auto *bridge = w->findChild<QToolButton *>(s("claude_bridge_button"));
        if (!bridge && ++m_waited < 20) {
            return;
        }
        m_poll.stop();
        m_crew = new Crew(w);
        m_dock = new QDockWidget(s("Claude"), w);
        m_dock->setObjectName(s("claude_chat_dock"));
        m_dock->setAllowedAreas(Qt::LeftDockWidgetArea | Qt::RightDockWidgetArea);
        auto *panel = new Panel;
        panel->setMinimumWidth(260);
        m_dock->setWidget(panel);
        w->addDockWidget(Qt::RightDockWidgetArea, m_dock);
        w->resizeDocks({m_dock}, {340}, Qt::Horizontal);
        // Claude must stop with Kdenlive, before the widgets are taken apart.
        QObject::connect(qApp, &QCoreApplication::aboutToQuit, m_dock, [this]() { delete m_dock->widget(); });

        QAction *show = m_dock->toggleViewAction();
        show->setText(s("Claude chat"));
        show->setToolTip(s("Show or hide the Claude chat"));
        QObject::connect(show, &QAction::triggered, panel, [panel](bool on) {
            if (on) {
                panel->focusInput();
            }
        });
        const auto bars = w->findChildren<QToolBar *>();
        for (QToolBar *b : bars) {
            if (b->objectName() == s("mainToolBar")) {
                auto *t = new QToolButton(b);
                t->setDefaultAction(show);
                t->setToolButtonStyle(Qt::ToolButtonTextOnly);
                t->setAutoRaise(true);
                t->setFocusPolicy(Qt::NoFocus);
                b->addWidget(t);
            }
        }
    }
};

class PanelPlugin : public QGenericPlugin
{
    Q_OBJECT
    Q_PLUGIN_METADATA(IID QGenericPluginFactoryInterface_iid FILE "panel.json")
public:
    QObject *create(const QString &key, const QString &) override
    {
        const QString exe = QFileInfo(QFileInfo(QCoreApplication::applicationFilePath()).canonicalFilePath()).completeBaseName().toLower();
        if (key.compare(s("claudepanel"), Qt::CaseInsensitive) != 0 || exe != s("kdenlive")) {
            return nullptr;
        }
        return new PanelHost;
    }
};

#include "panel.moc"
