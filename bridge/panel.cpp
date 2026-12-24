// SPDX-License-Identifier: GPL-3.0-or-later
//
// The Claude chat inside Kdenlive: a panel docked beside the timeline.
//
// It is a second Qt "generic" plugin next to the bridge, and separate on purpose: if the panel
// cannot load, the bridge and the chat in Claude Desktop still work.
//
// The panel holds no Claude of its own. It runs the user's own installed Claude Code, signed in
// by the user, with the user's own connectors, plugins and skills. Claude edits through the same
// MCP server as Claude Desktop does. What the panel needs to know (where that server is, how to
// start Claude, and which chat Kdenlive was opened from) is in ~/.kdenlive-claude/panel.json,
// written by the MCP server.

#include "crew.h"
#include "hands.h"

#include "beside.h"
#include "claude.h"
#include "composer.h"
#include "look.h"
#include "talk.h"

#include <QDockWidget>
#include <QFileDialog>
#include <QGenericPlugin>
#include <QLineEdit>
#include <QMainWindow>
#include <QSaveFile>
#include <QToolBar>
#include <QToolButton>
#include <QUrlQuery>

static const char *SERVER = "mcp__kdenlive__";

// ---------------------------------------------------------------- what a step is called

struct Named
{
    Icon icon;
    QString text;
};

// "claude.ai Google Drive" and "plugin:notes:notes" as people call them.
static QString connectorName(QString n)
{
    static const QRegularExpression before(s("^(claude\\.ai |claude_ai_|plugin[:_])"));
    n.remove(before);
    const QStringList parts = n.split(QLatin1Char(':'));
    n = parts.size() == 2 && parts[0].compare(parts[1], Qt::CaseInsensitive) == 0 ? parts[0] : parts.join(s(" "));
    n.replace(QLatin1Char('_'), QLatin1Char(' '));
    return n.isEmpty() ? n : n.left(1).toUpper() + n.mid(1);
}

static Named nameStep(const QString &tool, const QJsonObject &in)
{
    const auto word = [&in](const char *k, int most = 60) { return elide(in.value(s(k)).toString(), most); };
    const auto file = [&in](const char *k) { return QFileInfo(in.value(s(k)).toString()).fileName(); };
    if (tool.startsWith(s(SERVER))) {
        const QString t = tool.mid(int(qstrlen(SERVER)));
        if (t == s("timeline")) {
            return {Icon::Film, s("Read the timeline")};
        }
        if (t == s("look")) {
            return {Icon::Eye, s("Look at the picture")};
        }
        if (t == s("listen")) {
            return {Icon::Wave, s("Listen to the sound")};
        }
        if (t == s("graphic")) {
            return {Icon::Picture, in.contains(s("name")) ? s("Draw ") + word("name") : s("Draw a graphic")};
        }
        if (t == s("edit")) {
            return {Icon::Scissors, in.contains(s("label")) ? word("label", 80) : s("Edit the timeline")};
        }
        if (t == s("window")) {
            return {Icon::Window, in.contains(s("label")) ? word("label", 80) : in.contains(s("section")) ? s("Work in ") + word("section") : s("Use Kdenlive's window")};
        }
        if (t == s("kdenlive")) {
            static const QHash<QString, QString> words{
                {s("save"), s("Save the project")},          {s("undo"), s("Undo")},
                {s("redo"), s("Redo")},                      {s("render"), s("Render a test section")},
                {s("import"), s("Add files to the bin")},    {s("open"), s("Open a project")},
                {s("find"), s("Look up an effect")},         {s("plan"), s("Plan the work")},
                {s("play"), s("Play")},                      {s("status"), s("Check Kdenlive")},
            };
            const QString d = in.value(s("do")).toString();
            return {d == s("plan") ? Icon::Pen : Icon::Film, words.value(d, s("Check Kdenlive"))};
        }
        return {Icon::Film, s("Use a Kdenlive command")};
    }
    if (tool.startsWith(s("mcp__"))) {
        const QStringList parts = tool.mid(5).split(s("__"));
        QString what = parts.mid(1).join(s(" "));
        what.replace(QLatin1Char('_'), QLatin1Char(' ')).replace(QLatin1Char('-'), QLatin1Char(' '));
        return {Icon::Plug, connectorName(parts.value(0)) + (what.isEmpty() ? QString() : s(": ") + what)};
    }
    if (tool == s("Read")) {
        return {Icon::File, s("Read ") + file("file_path")};
    }
    if (tool == s("Write") || tool == s("Edit") || tool == s("NotebookEdit")) {
        return {Icon::Pen, (tool == s("Write") ? s("Write ") : s("Change ")) + file("file_path")};
    }
    if (tool == s("Bash") || tool == s("PowerShell")) {
        return {Icon::Terminal, in.contains(s("description")) ? word("description", 80) : in.contains(s("command")) ? s("Run ") + word("command", 60) : s("Run a command")};
    }
    if (tool == s("WebSearch")) {
        return {Icon::Globe, in.contains(s("query")) ? s("Search the web for “") + word("query") + s("”") : s("Search the web")};
    }
    if (tool == s("WebFetch")) {
        return {Icon::Globe, s("Read ") + QUrl(in.value(s("url")).toString()).host()};
    }
    if (tool == s("Skill")) {
        const QString k = word("skill").isEmpty() ? word("command") : word("skill");
        return {Icon::Piece, s("Use the skill ") + k};
    }
    if (tool == s("ToolSearch")) {
        return {Icon::Plug, s("Look up a tool")};
    }
    if (tool == s("Glob") || tool == s("Grep")) {
        return {Icon::Folder, s("Look for files")};
    }
    return {Icon::Dots, tool};
}

// ---------------------------------------------------------------- the panel

class Panel : public QWidget
{
public:
    explicit Panel(Crew *crew)
        : m_crew(crew)
    {
        setObjectName(s("claude_chat"));
        Look::follow(qApp->palette());
        setPalette(Look::palette(qApp->palette()));
        QFont f = font();
        f.setPointSizeF(qMax(f.pointSizeF(), 10.0));
        setFont(f);
        setMinimumWidth(270);

        auto *column = new QVBoxLayout(this);
        column->setContentsMargins(0, 0, 0, 0);
        column->setSpacing(0);

        m_top = new QWidget(this);
        auto *top = new QHBoxLayout(m_top);
        top->setContentsMargins(8, 5, 8, 5);
        top->setSpacing(2);
        m_title = new Pill(QString(), Pill::Quiet, m_top, true);
        m_title->setObjectName(s("claude_chat_title"));
        m_title->setToolTip(s("Earlier chats"));
        QObject::connect(m_title, &QAbstractButton::clicked, this, [this]() { chatsSheet(); });
        top->addWidget(m_title);
        top->addStretch();
        auto *fresh = new IconButton(Icon::Compose, s("New chat"), m_top);
        fresh->setObjectName(s("claude_chat_new"));
        QObject::connect(fresh, &QAbstractButton::clicked, this, [this]() { startAfresh(); });
        top->addWidget(fresh);
        column->addWidget(m_top);

        m_scroll = new QScrollArea(this);
        m_scroll->setWidgetResizable(true);
        m_scroll->setFrameShape(QFrame::NoFrame);
        m_scroll->setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
        m_scroll->setVerticalScrollBar(new Slim(m_scroll));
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

        auto *foot = new QWidget(this);
        auto *bottom = new QVBoxLayout(foot);
        bottom->setContentsMargins(10, 2, 10, 10);
        m_composer = new Composer(this);
        bottom->addWidget(m_composer);
        column->addWidget(foot);
        m_sheet = new Sheet(this);

        m_composer->send = [this](const QString &text, const QList<Thing> &things) { submit(text, things); };
        m_composer->stop = [this]() { interrupt(); };
        m_composer->input->entered = [this]() { warm(); };
        QObject::connect(m_composer->add, &QAbstractButton::clicked, this, [this]() { addSheet(); });
        QObject::connect(m_composer->tools, &QAbstractButton::clicked, this, [this]() { connectorsSheet(); });
        QObject::connect(m_composer->model, &QAbstractButton::clicked, this, [this]() { modelSheet(); });

        m_claude.heard = [this](const QJsonObject &o) { handle(o); };
        m_claude.gone = [this](bool never, const QString &errors) { stopped(never, errors); };

        const QJsonObject kept = readJson(homeFolder() + s("/chat.json"));
        m_model = kept.value(s("model")).toString(s("sonnet"));
        m_effort = kept.value(s("effort")).toString(s("low"));
        m_chats = kept.value(s("chats")).toArray();
        nameModel();

        if (m_crew) {
            m_crew->nameOf = [this](const QString &call) { return m_owners.value(call); };
            m_crew->chatSpot = [this](const QString &who) { return spot(who); };
            m_crew->told = [this](const QString &call, const QString &who, const QJsonObject &news) { told(call, who, news); };
            m_crew->pictured = [this](const QString &key, const QPixmap &p) { m_drawn.insert(m_keys.value(key), p); };
        }

        m_poll.setInterval(1500);
        QObject::connect(&m_poll, &QTimer::timeout, this, [this]() { adopt(); });
        m_poll.start();
        clear();
        adopt();
    }

    ~Panel() override
    {
        if (m_crew) {
            m_crew->nameOf = nullptr;
            m_crew->chatSpot = nullptr;
            m_crew->told = nullptr;
            m_crew->pictured = nullptr;
        }
        m_claude.heard = nullptr;
        m_claude.gone = nullptr;
        m_claude.stop();
    }

    void focusInput() { m_composer->input->setFocus(); }

    // Have Claude ready before the first word is written.
    void warm()
    {
        if (!m_claude.running() && !m_signedOut) {
            begin(true);
        }
    }

protected:
    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        p.fillRect(rect(), Look::now().page);
        p.setPen(Look::now().line);
        p.drawLine(0, m_top->height() - 1, width(), m_top->height() - 1);
    }

    void resizeEvent(QResizeEvent *) override
    {
        if (m_sheet->isVisible()) {
            m_sheet->fit();
        }
    }

    // Kdenlive changed between dark and light.
    void changeEvent(QEvent *e) override
    {
        QWidget::changeEvent(e);
        if (e->type() == QEvent::ApplicationPaletteChange || e->type() == QEvent::ThemeChange) {
            QTimer::singleShot(0, this, [this]() {
                Look::follow(qApp->palette());
                setPalette(Look::palette(qApp->palette()));
                update();
            });
        }
    }

private:
    QPointer<Crew> m_crew;
    Claude m_claude;
    QWidget *m_top;
    Pill *m_title;
    QScrollArea *m_scroll;
    QVBoxLayout *m_log{nullptr};
    Composer *m_composer;
    Sheet *m_sheet;
    QTimer m_poll;

    // which chat this is
    QString m_from;    // the chat that opened this window
    QString m_chatFile;
    QDateTime m_chatSeen;
    bool m_told{false}; // this panel's Claude knows what was said there
    QString m_session; // this panel's own chat
    QString m_own;     // the id a new chat was given, before Claude Code has said a word in it
    bool m_broke{false}; // the connection broke at work, so part of the last message may be done
    QString m_brief;   // what was said before, where that chat is not kept on this computer
    QString m_folder;
    QString m_name;
    qint64 m_adopted{0};
    bool m_talked{false};
    QJsonArray m_chats;

    // how Claude is set
    QString m_model;
    QString m_exact; // its full name, as Claude Code gives it
    QString m_effort;
    QJsonArray m_models;
    QJsonArray m_connectors;
    QStringList m_plugins;
    QJsonObject m_usage;
    bool m_ready{false};
    bool m_signedOut{false};

    // what is going on
    struct Waiting
    {
        QString text;
        QList<Thing> things;
        QPointer<QWidget> bubble;
        QString id{};
        bool taken{false}; // Claude has begun with it
    };
    QList<Waiting> m_outbox;
    bool m_gathering{false};
    bool m_follow{true};
    bool m_busy{false};
    bool m_stopping{false};
    bool m_running{false}; // Claude works on an answer at the moment
    bool m_tells{false};   // this Claude Code reports what becomes of each message
    bool m_answered{false}; // this Claude has produced something
    QList<Waiting> m_unanswered; // sent, and no answer started yet: sent again if that fails
    QSet<QString> m_streamed;   // answers that were shown while they were written
    QHash<int, QString> m_writing; // tool calls being written now, by their place in the answer
    QHash<QString, QString> m_partial;
    QPointer<QWidget> m_greeting;
    QPointer<Line> m_working;
    QPointer<Prose> m_reply;
    QPointer<Steps> m_steps;
    QPointer<Card> m_signIn;
    QList<QPointer<Steps>> m_groups; // all of them, as the end of a step can come late
    QPointer<Helpers> m_helpers;
    QHash<QString, QString> m_owners;  // by the id of a call: who made it
    QHash<QString, QString> m_parents; // by the id of a helper's call: the call that started the helper
    QHash<QString, QString> m_keys;    // by an unfinished clip's key: the call that makes it
    QHash<QString, QPixmap> m_drawn;   // by the id of a call: how far its picture is
    QHash<QString, QPointer<QWidget>> m_questions; // by request id
    QHash<QString, std::function<void(const QString &)>> m_inWords; // those that any words can answer
    QSet<QString> m_given;             // files the user sent along: Claude may read them

    // ---- the conversation on the screen

    void clear()
    {
        auto *page = new QWidget;
        m_log = new QVBoxLayout(page);
        m_log->setContentsMargins(14, 12, 14, 12);
        m_log->setSpacing(13);
        m_log->addStretch();
        m_scroll->setWidget(page);
        page->setAutoFillBackground(false);
        m_scroll->viewport()->setAutoFillBackground(false);
        m_owners.clear();
        m_parents.clear();
        m_keys.clear();
        m_drawn.clear();
        m_questions.clear();
        m_inWords.clear();
        m_partial.clear();
        m_writing.clear();
        m_reply = nullptr;
        m_steps = nullptr;
        m_groups.clear();
        m_helpers = nullptr;
        m_working = nullptr;
        m_follow = true;
        greet();
    }

    template<typename T>
    T *add(T *w)
    {
        // The line that says Claude is working stays below everything else.
        const int end = m_log->count() - 1 - (m_working ? 1 : 0);
        m_log->insertWidget(end, w);
        return w;
    }

    QWidget *page() const { return m_scroll->widget(); }

    void greet()
    {
        auto *g = new QWidget(page());
        auto *v = new QVBoxLayout(g);
        v->setContentsMargins(0, 26, 0, 0);
        v->setSpacing(7);
        auto *hello = new QLabel(s("What shall we change?"), g);
        QFont f = font();
        f.setPointSizeF(f.pointSizeF() * 1.55);
        hello->setFont(f);
        hello->setAlignment(Qt::AlignHCenter);
        hello->setWordWrap(true);
        v->addWidget(hello);
        auto *hint = new QLabel(s("Say “here” for the playhead and “this” for a selected clip. Every change is one Ctrl+Z."), g);
        hint->setAlignment(Qt::AlignHCenter);
        hint->setWordWrap(true);
        QPalette p = palette();
        p.setColor(QPalette::WindowText, Look::now().faint);
        hint->setPalette(p);
        v->addWidget(hint);
        v->addSpacing(12);
        const QList<QPair<Icon, QString>> ideas{{Icon::Scissors, s("Tighten this cut and take out the pauses")},
                                                {Icon::Picture, s("Make an animated title here")},
                                                {Icon::Wave, s("Lower the music while somebody is talking")},
                                                {Icon::Film, s("Match the colours of all clips")}};
        for (const auto &i : ideas) {
            auto *c = new Choice(i.second, QString(), g, i.first);
            QObject::connect(c, &QAbstractButton::clicked, this, [this, i]() {
                m_composer->input->setPlainText(i.second);
                m_composer->input->moveCursor(QTextCursor::End);
                focusInput();
            });
            v->addWidget(c);
        }
        m_greeting = add(g);
    }

    void ungreet()
    {
        if (m_greeting) {
            m_greeting->hide();
            m_greeting->deleteLater();
            m_greeting = nullptr;
        }
    }

    // Something to know, with one thing to do about it.
    Card *note(const QString &text, const QString &button = QString(), const std::function<void()> &action = nullptr, bool bad = false)
    {
        ungreet();
        auto *c = new Card(page(), bad ? Look::now().bad : QColor());
        c->words(text);
        if (action) {
            auto *h = c->row();
            auto *b = new Pill(button, Pill::Solid, c);
            QObject::connect(b, &QAbstractButton::clicked, this, action);
            h->addWidget(b);
            h->addStretch();
        }
        m_steps = nullptr;
        m_reply = nullptr;
        return add(c);
    }

    QWidget *userSaid(const QString &text, const QList<Thing> &things)
    {
        ungreet();
        QList<QPair<QString, QPixmap>> shown;
        for (const Thing &t : things) {
            shown << qMakePair(t.name, t.picture);
        }
        QWidget *b = add(new Bubble(text, shown, page()));
        m_steps = nullptr;
        m_reply = nullptr;
        m_follow = true;
        m_scroll->verticalScrollBar()->setValue(m_scroll->verticalScrollBar()->maximum());
        return b;
    }

    void replyPiece(const QString &text)
    {
        if (!m_reply) {
            if (text.trimmed().isEmpty()) {
                return;
            }
            ungreet();
            m_reply = add(new Prose(page()));
            m_steps = nullptr;
        }
        m_reply->more(text);
    }

    Steps *steps()
    {
        if (!m_steps) {
            ungreet();
            m_steps = add(new Steps(page()));
            m_groups << m_steps;
            m_reply = nullptr;
        }
        return m_steps;
    }

    void status(const QString &what)
    {
        if (m_working) {
            m_working->set(Line::Busy, what);
        }
    }

    void setBusy(bool on)
    {
        if (on && !m_working) {
            m_working = new Line(page());
            m_log->insertWidget(m_log->count() - 1, m_working);
            m_working->timed(true);
            m_working->set(Line::Busy, s("Thinking…"));
        } else if (!on && m_working) {
            m_working->hide();
            m_working->deleteLater();
            m_working = nullptr;
        }
        m_busy = on;
        m_stopping = m_stopping && on;
        m_composer->busy(on);
    }

    // Where a pointer sets out from: its helper's line in the chat, or the line that says Claude works.
    QPoint spot(const QString &who) const
    {
        if (!isVisible()) {
            return {};
        }
        QPoint at;
        if (!Crew::isMain(who) && m_helpers) {
            at = m_helpers->spot(who);
        } else if (m_working) {
            at = m_working->mapToGlobal(QPoint(8, m_working->height() / 2));
        }
        const QRect seen(m_scroll->viewport()->mapToGlobal(QPoint(0, 0)), m_scroll->viewport()->size());
        return at.isNull() || !seen.contains(at) ? m_composer->mapToGlobal(QPoint(20, 0)) : at;
    }

    // ---- which chat this is

    // Take over from the chat that opened Kdenlive, unless the user is already talking here.
    void adopt()
    {
        if (m_talked) {
            return;
        }
        const QFileInfo f(homeFolder() + s("/panel.json"));
        const qint64 at = f.exists() ? f.lastModified().toMSecsSinceEpoch() : 0;
        if (at == m_adopted) {
            // The other chat may still be going on: show it as it is now.
            if (!m_from.isEmpty() && QFileInfo(m_chatFile).lastModified() != m_chatSeen) {
                clear();
                recall(m_from, s("From your chat in Claude Desktop"));
            }
            return;
        }
        m_adopted = at;
        const QJsonObject j = readJson(f.filePath());
        // Left from another day's Kdenlive: that chat did not open this window.
        const bool fresh = QDateTime::currentSecsSinceEpoch() - qint64(j.value(s("opened")).toDouble()) < 10 * 60;
        const QString from = fresh ? j.value(s("session")).toString() : QString();
        const QString folder = j.value(s("folder")).toString();
        m_folder = QFileInfo(folder).isDir() ? folder : QString();
        m_brief = fresh ? j.value(s("brief")).toString() : QString();
        if (from != m_from || from.isEmpty()) {
            m_from = from;
            m_claude.stop();
            m_ready = false;
            clear();
            entitle(QString());
            if (!m_from.isEmpty()) {
                recall(m_from, s("From your chat in Claude Desktop"));
            } else if (!m_brief.isEmpty()) {
                add(new Rule(s("Claude knows what you talked about in Claude Desktop"), page()));
            }
        }
        if (j.contains(s("server"))) {
            QTimer::singleShot(1200, this, [this]() { warm(); });
        }
    }

    // Show the end of a chat again, so that it can be carried on.
    void recall(const QString &session, const QString &heading)
    {
        m_chatFile = transcript(session);
        m_chatSeen = QFileInfo(m_chatFile).lastModified();
        const QList<Said> said = readBack(m_chatFile, 14);
        if (said.isEmpty()) {
            return;
        }
        ungreet();
        add(new Rule(heading, page()));
        for (const Said &x : said) {
            if (x.user) {
                if (m_name.isEmpty()) {
                    entitle(elide(x.text, 48));
                }
                userSaid(x.text.left(4000), {});
                continue;
            }
            if (!x.text.isEmpty()) {
                replyPiece(x.text.left(8000));
                m_reply = nullptr;
            }
            int n = 0;
            for (const auto &t : x.steps) {
                const Named what = nameStep(t.first, t.second);
                const QString id = s("then-%1").arg(++n);
                steps()->add(id, what.icon, what.text);
                steps()->done(id, true, QString());
            }
            m_steps = nullptr;
        }
        add(new Rule(s("Now here"), page()));
        m_steps = nullptr;
        m_reply = nullptr;
    }

    // What was said before, for a Claude that was not there. Beginning anew with this answers much
    // sooner, and uses far less of the user's plan, than taking the whole earlier chat along.
    QString before() const
    {
        if (m_from.isEmpty()) {
            return m_brief;
        }
        const QList<Said> said = readBack(m_chatFile, 60);
        QStringList lines;
        int room = 9000;
        for (auto x = said.crbegin(); x != said.crend(); ++x) {
            QString line = (x->user ? s("User: ") : s("Claude: ")) + elide(x->text, x->user ? 1500 : 700);
            QStringList did;
            for (const auto &t : x->steps) {
                did << nameStep(t.first, t.second).text;
            }
            if (!did.isEmpty()) {
                line += s(" [") + elide(did.join(s("; ")), 300) + QLatin1Char(']');
            }
            room -= int(line.size());
            if (room < 0 && !lines.isEmpty()) {
                break;
            }
            lines.prepend(line);
        }
        if (lines.isEmpty()) {
            return m_brief;
        }
        return lines.join(QLatin1Char('\n')) + s("\n(All of that chat is in ") + QDir::toNativeSeparators(m_chatFile)
            + s(", one JSON object per line. Look something up there only if it is missing here.)");
    }

    void entitle(const QString &name)
    {
        m_name = name;
        m_title->setText(name.isEmpty() ? s("New chat") : name);
        m_title->updateGeometry();
    }

    void startAfresh()
    {
        m_claude.stop();
        m_ready = false;
        m_from.clear();
        m_session.clear();
        m_own.clear();
        m_broke = false;
        m_brief.clear();
        m_told = false;
        m_outbox.clear();
        m_unanswered.clear();
        m_gathering = false;
        m_running = false;
        m_talked = true;
        m_answered = false;
        setBusy(false);
        if (m_crew) {
            m_crew->finish();
        }
        clear();
        entitle(QString());
        focusInput();
        warm();
    }

    void openChat(const QJsonObject &chat)
    {
        startAfresh();
        m_session = chat.value(s("id")).toString();
        m_folder = chat.value(s("folder")).toString();
        entitle(chat.value(s("title")).toString());
        recall(m_session, s("Earlier"));
        m_claude.stop();
        warm();
    }

    void keep()
    {
        if (!m_session.isEmpty() && m_talked) {
            QJsonArray left{QJsonObject{{s("id"), m_session}, {s("title"), m_name}, {s("folder"), m_folder}, {s("at"), double(QDateTime::currentSecsSinceEpoch())}}};
            for (const QJsonValue &c : std::as_const(m_chats)) {
                if (c.toObject().value(s("id")).toString() != m_session && left.size() < 30) {
                    left << c;
                }
            }
            m_chats = left;
        }
        QDir().mkpath(homeFolder());
        QSaveFile f(homeFolder() + s("/chat.json"));
        if (f.open(QIODevice::WriteOnly)) {
            f.write(QJsonDocument(QJsonObject{{s("model"), m_model}, {s("effort"), m_effort}, {s("chats"), m_chats}}).toJson());
            f.commit();
        }
    }

    // ---- the sheets

    bool again(const QString &kind)
    {
        const bool same = m_sheet->isVisible() && m_sheet->what == kind;
        m_sheet->shut();
        return same;
    }

    void chatsSheet()
    {
        if (again(s("chats"))) {
            return;
        }
        m_sheet->clear(s("chats"));
        m_sheet->row(Icon::Compose, s("New chat"), QString(), [this]() {
            m_sheet->shut();
            startAfresh();
        });
        if (!m_session.isEmpty()) {
            m_sheet->row(Icon::Out, s("Open this chat in Claude Desktop"), QString(), [this]() {
                m_sheet->shut();
                QProcess p;
                p.setProgram(findClaude(readJson(homeFolder() + s("/panel.json")).value(s("claude")).toString()));
                p.setArguments({s("--desktop"), s("--resume"), m_session});
                p.setWorkingDirectory(room());
                p.startDetached();
            });
        }
        if (!m_chats.isEmpty()) {
            m_sheet->heading(s("Earlier chats"));
        }
        for (const QJsonValue &v : std::as_const(m_chats)) {
            const QJsonObject c = v.toObject();
            const QDateTime at = QDateTime::fromSecsSinceEpoch(qint64(c.value(s("at")).toDouble()));
            const bool today = at.date() == QDate::currentDate();
            m_sheet->row(Icon::None, c.value(s("title")).toString(), today ? at.toString(s("HH:mm")) : at.toString(s("d MMM, HH:mm")), [this, c]() {
                m_sheet->shut();
                openChat(c);
            })->ticked(c.value(s("id")).toString() == m_session);
        }
        m_sheet->open(m_title, true);
    }

    void addSheet()
    {
        if (again(s("add"))) {
            return;
        }
        m_sheet->clear(s("add"));
        m_sheet->row(Icon::File, s("Add files or pictures"), s("Or drop them on the message box"), [this]() {
            m_sheet->shut();
            const QStringList files = QFileDialog::getOpenFileNames(window(), s("Add files for Claude"), m_folder);
            for (const QString &f : files) {
                m_composer->attach(Thing::file(f));
            }
        });
        m_sheet->row(Icon::Picture, s("Show Claude this frame"), s("The picture at the playhead"), [this]() {
            m_sheet->shut();
            frame();
        });
        m_sheet->row(Icon::Slash, s("Commands and skills"), s("The same list opens when you type /"), [this]() {
            m_sheet->shut();
            m_composer->slash();
        });
        m_sheet->row(Icon::Plug, s("Connectors and plugins"), QString(), [this]() { connectorsSheet(); });
        m_sheet->open(m_composer, false);
    }

    void frame()
    {
        warm();
        if (!m_crew) {
            return;
        }
        m_crew->ask({{s("want"), s("frame")}}, 6000, [this](const QJsonObject &a) {
            const QImage i = QImage::fromData(QByteArray::fromBase64(a.value(s("image")).toString().toLatin1()));
            if (i.isNull()) {
                note(s("The picture at the playhead could not be taken. ") + a.value(s("error")).toString());
            } else {
                m_composer->attach(Thing::of(i, a.value(s("name")).toString(s("Frame"))));
            }
        });
    }

    void connectorsSheet()
    {
        if (again(s("connectors"))) {
            return;
        }
        warm();
        drawConnectors();
        m_sheet->open(m_composer, false);
        refreshConnectors();
    }

    void refreshConnectors()
    {
        if (!m_claude.running()) {
            return;
        }
        m_claude.ask({{s("subtype"), s("mcp_status")}}, [this](const QJsonObject &a, const QString &) {
            const QJsonArray now = a.value(s("mcpServers")).toArray();
            bool pending = false;
            bool wanting = false;
            for (const QJsonValue &v : now) {
                pending = pending || v.toObject().value(s("status")).toString() == s("pending");
                wanting = wanting || v.toObject().value(s("status")).toString() == s("needs-auth");
            }
            m_composer->tools->mark(wanting ? Look::now().accent : QColor());
            const bool open = m_sheet->isVisible() && m_sheet->what == s("connectors");
            if (now != m_connectors) {
                m_connectors = now;
                if (open) {
                    drawConnectors();
                    m_sheet->fit();
                }
            }
            if (open || pending) {
                QTimer::singleShot(open ? 1500 : 4000, this, [this]() { refreshConnectors(); });
            }
        });
    }

    void drawConnectors()
    {
        m_sheet->clear(s("connectors"));
        m_sheet->heading(s("Connectors"));
        int n = 0;
        for (const QJsonValue &v : std::as_const(m_connectors)) {
            const QJsonObject c = v.toObject();
            const QString name = c.value(s("name")).toString();
            if (name == s("kdenlive")) {
                continue;
            }
            ++n;
            const QString state = c.value(s("status")).toString();
            const int tools = int(c.value(s("tools")).toArray().size());
            const bool ours = c.value(s("scope")).toString() == s("claudeai") || name.startsWith(s("claude.ai "));
            const QString about = state == s("connected") ? (tools ? s("Connected, %1 tools").arg(tools) : s("Connected"))
                : state == s("needs-auth")                ? s("Click to sign in")
                : state == s("pending")                   ? s("Connecting…")
                : state == s("disabled")                  ? s("Off")
                                                          : s("Could not connect. Click to try again");
            SheetRow *r = m_sheet->row(Icon::Plug, connectorName(name), about, [this, name, state, ours]() {
                if (state == s("needs-auth")) {
                    if (ours) {
                        QDesktopServices::openUrl(QUrl(s("https://claude.ai/customize/connectors")));
                    } else {
                        console({s("mcp"), s("login"), name});
                    }
                } else if (state == s("failed")) {
                    m_claude.ask({{s("subtype"), s("mcp_reconnect")}, {s("serverName"), name}});
                }
            });
            if (state == s("needs-auth") || state == s("failed")) {
                r->tell(state == s("failed") ? Look::now().bad : Look::now().accent);
            }
            Toggle *t = r->toggle(state != s("disabled"));
            QObject::connect(t, &QAbstractButton::toggled, this, [this, name](bool on) {
                m_claude.ask({{s("subtype"), s("mcp_toggle")}, {s("serverName"), name}, {s("enabled"), on}});
            });
        }
        if (!n) {
            m_sheet->heading(m_signedOut ? s("Sign in to see your connectors.")
                                 : m_ready ? s("None yet. Connectors you add in Claude appear here by themselves.")
                                           : s("Looking them up…"));
        }
        m_sheet->row(Icon::Out, s("Manage connectors"), s("Opens claude.ai"), [this]() {
            m_sheet->shut();
            QDesktopServices::openUrl(QUrl(s("https://claude.ai/customize/connectors")));
        });
        if (!m_plugins.isEmpty()) {
            m_sheet->heading(s("Plugins"));
            for (const QString &p : std::as_const(m_plugins)) {
                m_sheet->row(Icon::Piece, connectorName(p), QString(), [this, p]() {
                    m_sheet->shut();
                    m_composer->input->setPlainText(s("/") + p);
                    m_composer->input->moveCursor(QTextCursor::End);
                    focusInput();
                });
            }
        }
    }

    // "Sonnet 5.6" out of "Sonnet 5.6 · Most efficient for simpler tasks".
    static QString shortName(const QJsonObject &m)
    {
        const QString about = m.value(s("description")).toString();
        const QString first = about.section(s(" · "), 0, 0);
        return first.startsWith(m.value(s("displayName")).toString()) ? first : m.value(s("displayName")).toString();
    }

    static QString effortName(const QString &e)
    {
        static const QHash<QString, QString> names{{s("low"), s("Fast")}, {s("medium"), s("Balanced")}, {s("high"), s("Careful")}, {s("xhigh"), s("Very careful")}, {s("max"), s("Most careful")}};
        return names.value(e, e);
    }

    void nameModel()
    {
        QString name = m_model.left(1).toUpper() + m_model.mid(1);
        for (const QJsonValue &v : std::as_const(m_models)) {
            if (v.toObject().value(s("value")).toString() == m_model) {
                name = shortName(v.toObject());
            }
        }
        m_composer->model->setText(name + s(" · ") + effortName(m_effort));
        m_composer->model->updateGeometry();
    }

    void modelSheet()
    {
        if (again(s("model"))) {
            return;
        }
        warm();
        drawModels();
        m_sheet->open(m_composer, false);
        if (m_claude.running()) {
            m_claude.ask({{s("subtype"), s("get_usage")}, {s("skip_behaviors"), true}}, [this](const QJsonObject &a, const QString &) {
                m_usage = a.value(s("rate_limits")).toObject();
                if (m_sheet->isVisible() && m_sheet->what == s("model") && !m_usage.isEmpty()) {
                    drawModels();
                    m_sheet->fit();
                }
            });
        }
    }

    void drawModels()
    {
        m_sheet->clear(s("model"));
        QJsonObject now;
        for (const QJsonValue &v : std::as_const(m_models)) {
            const QJsonObject m = v.toObject();
            const QString value = m.value(s("value")).toString();
            if (value == s("default")) {
                continue;
            }
            if (value == m_model) {
                now = m;
            }
            // The price per token means nothing to somebody on a plan.
            QStringList about = m.value(s("description")).toString().split(s(" · ")).mid(1);
            about.removeIf([](const QString &a) { return a.contains(s("Mtok")); });
            m_sheet->row(Icon::None, shortName(m), about.join(s(" · ")), [this, value]() {
                m_sheet->shut();
                m_model = value;
                nameModel();
                keep();
                m_claude.ask({{s("subtype"), s("set_model")}, {s("model"), value}});
            })->ticked(value == m_model);
        }
        if (m_models.isEmpty()) {
            m_sheet->heading(m_signedOut ? s("Sign in to choose a model.") : s("Looking them up…"));
        }
        QStringList levels;
        const auto all = now.value(s("supportedEffortLevels")).toArray();
        for (const QJsonValue &e : all) {
            levels << e.toString();
        }
        if (levels.isEmpty()) {
            levels = QStringList{s("low"), s("medium"), s("high")};
        }
        m_sheet->heading(s("How long it thinks"));
        static const QHash<QString, QString> words{{s("low"), s("Starts at once. Best for edits you watch")},
                                                   {s("medium"), s("Thinks a little first")},
                                                   {s("high"), s("For tricky work. Slower, and uses more of your plan")}};
        for (const QString &e : std::as_const(levels)) {
            m_sheet->row(Icon::None, effortName(e), words.value(e), [this, e]() {
                m_sheet->shut();
                m_effort = e;
                nameModel();
                keep();
                m_claude.ask({{s("subtype"), s("apply_flag_settings")}, {s("settings"), QJsonObject{{s("effortLevel"), e}}}});
            })->ticked(e == m_effort);
        }
        QStringList used;
        const auto window = [this, &used](const char *key, const QString &name, const QString &format) {
            const QJsonObject w = m_usage.value(s(key)).toObject();
            if (w.value(s("utilization")).isDouble()) {
                const QDateTime at = QDateTime::fromString(w.value(s("resets_at")).toString(), Qt::ISODateWithMs).toLocalTime();
                used << name.arg(qRound(w.value(s("utilization")).toDouble())) + (at.isValid() ? s(", starts again ") + at.toString(format) : QString());
            }
        };
        window("five_hour", s("%1% of this session used"), s("HH:mm"));
        window("seven_day", s("%1% of this week used"), s("ddd HH:mm"));
        if (!used.isEmpty()) {
            m_sheet->heading(s("Your plan"));
            m_sheet->heading(used.join(QLatin1Char('\n')));
        }
        // The models come from the user's Claude Code: which one that is, and how to get the next ones.
        const QString exe = findClaude(readJson(homeFolder() + s("/panel.json")).value(s("claude")).toString());
        if (exe.isEmpty()) {
            return;
        }
        m_sheet->heading(s("Claude Code ") + versionOf(exe).toString() + (m_exact.isEmpty() ? QString() : s(" · ") + m_exact));
        if (!exe.contains(s("claude-code/"))) { // Claude Desktop looks after its own
            m_sheet->row(Icon::None, s("Update Claude Code"), s("New models come with new versions"), [this]() {
                m_sheet->shut();
                m_claude.stop(); // the next message starts the new one
                setBusy(false);
                console({s("update")});
            });
        }
    }

    // ---- Claude itself

    QString room() const
    {
        if (!m_folder.isEmpty() && QFileInfo(m_folder).isDir()) {
            return m_folder;
        }
        const QString own = homeFolder() + s("/chat");
        QDir().mkpath(own);
        return own;
    }

    void submit(const QString &text, const QList<Thing> &things)
    {
        if (text == s("/clear") || text == s("/new") || text == s("/reset")) {
            m_composer->empty();
            startAfresh();
            return;
        }
        if (m_signedOut) {
            signedOut(); // the text stays, to send again
            return;
        }
        if (!m_inWords.isEmpty() && things.isEmpty() && !text.startsWith(QLatin1Char('/'))) {
            const auto answer = m_inWords.cbegin().value(); // it is about the question that is open
            m_composer->empty();
            answer(text);
            return;
        }
        if (!m_claude.running() && !begin(false)) {
            return;
        }
        m_composer->empty();
        m_talked = true;
        if (m_name.isEmpty()) {
            entitle(elide(text.isEmpty() ? things.first().name : text, 48));
        }
        QWidget *bubble = userSaid(text, things);
        for (const Thing &t : things) {
            if (!t.path.isEmpty()) {
                m_given << QDir::cleanPath(t.path);
            }
        }
        m_outbox << Waiting{text, things, bubble};
        setBusy(true);
        deliver();
    }

    // A message goes out with what is on the timeline right now, so that Claude can begin with the
    // first change instead of with reading.
    void deliver()
    {
        if (m_outbox.isEmpty() || !m_ready || m_gathering) {
            return;
        }
        m_gathering = true;
        const bool command = m_outbox.first().text.startsWith(QLatin1Char('/'));
        const auto go = [this](const QString &now) {
            m_gathering = false;
            if (m_outbox.isEmpty() || !m_claude.running()) {
                return;
            }
            Waiting w = m_outbox.takeFirst();
            w.id = QUuid::createUuid().toString(QUuid::WithoutBraces);
            w.taken = false;
            m_unanswered << w;
            QJsonArray content;
            QStringList files;
            for (const Thing &t : w.things) {
                if (!t.data.isEmpty()) {
                    content << QJsonObject{{s("type"), s("image")},
                                           {s("source"), QJsonObject{{s("type"), s("base64")}, {s("media_type"), t.media}, {s("data"), QString::fromLatin1(t.data.toBase64())}}}};
                }
                if (!t.path.isEmpty()) {
                    files << QDir::toNativeSeparators(t.path);
                }
            }
            if (!w.text.isEmpty()) {
                content << QJsonObject{{s("type"), s("text")}, {s("text"), w.text}};
            }
            QString aside;
            if (!files.isEmpty()) {
                aside += s("Files the user attached to this message:\n") + files.join(QLatin1Char('\n')) + s("\n\n");
            }
            const QString earlier = m_session.isEmpty() && !m_told ? before() : QString();
            if (!earlier.isEmpty()) {
                aside += s("What was said before, in the user's chat in Claude Desktop that opened this window. It is the same chat to them:\n") + earlier + s("\n\n");
            }
            m_told = true;
            if (std::exchange(m_broke, false)) {
                aside += s("The connection to you broke while you were at work on the user's message before this one, so part of it may be done already. "
                           "Compare with the timeline and do only what is still missing.\n\n");
            }
            aside += now;
            if (!aside.trimmed().isEmpty()) {
                content << QJsonObject{{s("type"), s("text")}, {s("text"), s("<kdenlive-now>\n") + aside.trimmed() + s("\n</kdenlive-now>")}};
            }
            m_claude.say(content, w.id);
            expect(20000);
            deliver();
        };
        if (command || !m_crew) {
            go(QString());
        } else {
            m_crew->ask({{s("want"), s("now")}}, 1500, [go](const QJsonObject &a) { go(a.value(s("text")).toString()); });
        }
    }

    // What runs Claude's Kdenlive tools. The extension fetches it for a computer that has none.
    static QString findNode(const QJsonObject &panel)
    {
        const QString known = panel.value(s("server")).toObject().value(s("command")).toString();
        if (!known.isEmpty()) {
            return known;
        }
        const QString installed = qEnvironmentVariable("ProgramFiles") + s("/nodejs/node.exe");
        for (const QString &f : {panel.value(s("node")).toString(), installed, QStandardPaths::findExecutable(s("node"))}) {
            if (!f.isEmpty() && QFileInfo(f).isFile() && QFileInfo(f).isExecutable()) {
                return f;
            }
        }
        return {};
    }

    bool begin(bool quietly)
    {
        const QJsonObject j = readJson(homeFolder() + s("/panel.json"));
        const QString exe = findClaude(j.value(s("claude")).toString());
        QJsonObject server = j.value(s("server")).toObject();
        const QString node = findNode(j);
        if (exe.isEmpty() || server.isEmpty() || node.isEmpty()) {
            if (!quietly) {
                note(exe.isEmpty()                      ? s("Claude Code was not found on this computer. The panel uses it to run Claude on your own account. "
                                                            "Install it from claude.com/claude-code, then send your message again.")
                         : server.isEmpty()             ? s("The panel is not set up yet. In Claude Desktop, ask Claude to open Kdenlive once, then send your message again.")
                         : j.contains(s("failed"))      ? s("Claude's Kdenlive tools need Node.js, and it could not be downloaded. Install it from nodejs.org, then send your message again.")
                                                        : s("Node.js, which runs Claude's Kdenlive tools, is being downloaded. That happens only once. Send your message again in a moment."));
            }
            return false;
        }
        server.insert(s("command"), node);
        const QJsonObject config{{s("mcpServers"), QJsonObject{{s("kdenlive"), server}}}};
        QStringList args{s("-p"),
                         s("--input-format"), s("stream-json"),
                         s("--output-format"), s("stream-json"),
                         s("--verbose"),
                         s("--include-partial-messages"),
                         s("--permission-prompt-tool"), s("stdio"),
                         s("--model"), m_model,
                         s("--effort"), m_effort,
                         s("--mcp-config"), QString::fromUtf8(QJsonDocument(config).toJson(QJsonDocument::Compact))};
        const auto more = j.value(s("configs")).toArray(); // files with the tools of the user's Claude Desktop
        for (const QJsonValue &f : more) {
            if (!readJson(f.toString()).value(s("mcpServers")).toObject().isEmpty()) {
                args << f.toString();
            }
        }
        const auto rest = j.value(s("args")).toArray();
        for (const QJsonValue &a : rest) {
            args << a.toString();
        }
        // A new chat gets its id from here. Otherwise it could not be found again if Claude Code fell
        // silent before its first word.
        if (m_session.isEmpty() && m_own.isEmpty()) {
            m_own = QUuid::createUuid().toString(QUuid::WithoutBraces);
        }
        if (m_session.isEmpty() && transcript(m_own).isEmpty()) {
            args << s("--session-id") << m_own;
        } else {
            args << s("--resume") << (m_session.isEmpty() ? m_own : m_session);
        }
        m_ready = false;
        m_running = false;
        m_stopping = false;
        m_tells = false;
        m_answered = false;
        m_unanswered.clear();
        m_streamed.clear();
        m_claude.start(exe, args, room());
        m_claude.ask({{s("subtype"), s("initialize")}}, [this](const QJsonObject &a, const QString &) { ready(a); });
        return m_claude.running();
    }

    void ready(const QJsonObject &a)
    {
        m_ready = true;
        m_models = a.value(s("models")).toArray();
        nameModel();
        QList<Picker::Item> commands;
        const auto all = a.value(s("commands")).toArray();
        for (const QJsonValue &v : all) {
            const QJsonObject c = v.toObject();
            commands << Picker::Item{QLatin1Char('/') + c.value(s("name")).toString(), c.value(s("description")).toString()};
        }
        m_composer->commands(commands);
        const QJsonObject account = a.value(s("account")).toObject();
        const bool own = account.value(s("apiProvider")).toString(s("firstParty")) == s("firstParty");
        if (own && account.value(s("tokenSource")).toString() == s("none") && account.value(s("apiKeySource")).toString(s("none")) == s("none")) {
            signedOut();
            return;
        }
        refreshConnectors();
        if (m_sheet->isVisible() && m_sheet->what == s("model")) {
            drawModels();
            m_sheet->fit();
        }
        // The Kdenlive tools join a moment after Claude does; the first message waits for them.
        waitForTools(25);
    }

    void waitForTools(int tries)
    {
        if (!m_crew || m_crew->joined() || tries <= 0) {
            deliver();
        } else {
            QTimer::singleShot(100, this, [this, tries]() { waitForTools(tries - 1); });
        }
    }

    void interrupt()
    {
        if (!m_claude.running()) {
            return;
        }
        for (const QString &id : m_questions.keys()) {
            decide(id, QJsonObject{{s("behavior"), s("deny")}, {s("message"), s("The user pressed Stop.")}, {s("interrupt"), true}});
        }
        if (!m_running && m_unanswered.isEmpty()) { // Claude knows of nothing yet
            m_outbox.clear();
            closeAll(false);
            setBusy(false);
            add(new Rule(s("Stopped"), page()));
            return;
        }
        // What the user wrote since then stays, and is what Claude goes on with.
        m_stopping = true;
        m_claude.ask({{s("subtype"), s("interrupt")}});
        expect(8000);
        status(s("Stopping…"));
    }

    // Claude Code confirms a message and a stop at once. If not a word comes back, the connection to
    // it is broken. Then it is ended, and the next message starts it again in the same chat.
    void expect(int patience)
    {
        QTimer::singleShot(patience, this, [this, signs = m_claude.signs()]() {
            if (!m_claude.running() || m_claude.signs() != signs) {
                return;
            }
            const bool wanted = m_stopping;
            const QString words = m_unanswered.isEmpty() ? QString() : m_unanswered.last().text;
            m_claude.stop();
            m_ready = false;
            m_running = false;
            m_stopping = false;
            m_outbox.clear();
            broke();
            closeAll(false);
            setBusy(false);
            if (wanted) {
                add(new Rule(s("Stopped"), page()));
                return;
            }
            note(s("Claude does not answer any more. Send your message again: that starts it again. It still knows this chat, and looks first at what is done already."), QString(), nullptr, true);
            if (m_composer->input->toPlainText().isEmpty()) {
                m_composer->input->setPlainText(words);
                m_composer->input->moveCursor(QTextCursor::End);
            }
        });
    }

    // What the next Claude has to know: that part of the work may be done, or everything from the
    // beginning if not even the first message has arrived.
    void broke()
    {
        if (m_session.isEmpty() && transcript(m_own).isEmpty()) {
            m_told = false;
        } else {
            m_broke = true;
        }
    }

    // The process has gone. While a message waits for its answer, that needs an explanation.
    void stopped(bool neverStarted, const QString &errors)
    {
        m_ready = false;
        m_running = false;
        const bool waiting = m_busy;
        closeAll(false);
        setBusy(false);
        if (lost(errors)) {
            return;
        }
        if (!waiting) {
            return; // the next message starts it again, in the same chat
        }
        broke();
        if (neverStarted) {
            note(s("Claude Code could not be started."), QString(), nullptr, true);
        } else if (needsSignIn(errors)) {
            signedOut();
        } else {
            note(s("Claude stopped unexpectedly. Send your message again, or write \"Go on\": that starts it again. It still knows this chat, and looks first at what is done already.")
                     + (errors.trimmed().isEmpty() ? QString() : s("\n\n") + elide(errors.trimmed(), 300)),
                 QString(), nullptr, true);
        }
    }

    // An earlier chat of this panel that is not kept any more: say so and go on without it.
    bool lost(const QString &error)
    {
        if (m_answered || !(error.contains(s("No conversation found")) || error.contains(s("already in use")))) {
            return false;
        }
        const bool talked = !m_session.isEmpty();
        m_told = m_told && talked;
        m_claude.stop();
        m_session.clear();
        m_own.clear();
        m_outbox = m_unanswered + m_outbox;
        m_unanswered.clear();
        if (talked && !m_outbox.isEmpty()) {
            note(s("This chat is not kept on this computer any more, so Claude does not remember it. It can still see the project."));
        }
        if (begin(m_outbox.isEmpty()) && !m_outbox.isEmpty()) {
            setBusy(true);
        }
        return true;
    }

    static bool needsSignIn(const QString &error)
    {
        const QString e = error.toLower();
        return e.contains(s("/login")) || e.contains(s("not logged in")) || e.contains(s("authenticat")) || e.contains(s("oauth"));
    }

    void explain(const QString &error)
    {
        if (needsSignIn(error)) {
            signedOut();
        } else {
            note(error.isEmpty() ? s("Claude stopped unexpectedly. Send your message again to go on.") : elide(error, 500), QString(), nullptr, true);
        }
    }

    // Claude Code keeps its own sign-in, and asks for it in the browser.
    void signedOut()
    {
        m_claude.stop(); // it would keep the old sign-in
        m_ready = false;
        m_signedOut = true;
        closeAll(false);
        setBusy(false);
        if (m_signIn) {
            m_signIn->hide();
            m_signIn->deleteLater();
        }
        const QPointer<QWidget> hello = std::exchange(m_greeting, nullptr); // goes on saying what can be done here
        QPointer<Card> c = note(s("Sign in once, so that this chat can use your Claude account. Your browser opens and asks you to confirm."), s("Sign in"), [this]() {
            console({s("auth"), s("login")});
            awaitSignIn(100);
        });
        c->setObjectName(s("claude_sign_in"));
        m_signIn = c;
        m_greeting = hello;
    }

    void awaitSignIn(int tries)
    {
        auto *p = new QProcess(this);
#ifdef Q_OS_WIN
        quietly(*p);
#endif
        QObject::connect(p, &QProcess::finished, this, [this, p, tries]() {
            const bool in = QJsonDocument::fromJson(p->readAllStandardOutput()).object().value(s("loggedIn")).toBool();
            p->deleteLater();
            if (in) {
                m_signedOut = false;
                if (m_signIn) {
                    m_signIn->hide();
                    m_signIn->deleteLater();
                }
                m_outbox = m_unanswered + m_outbox;
                m_unanswered.clear();
                if (begin(false) && !m_outbox.isEmpty()) {
                    setBusy(true);
                }
            } else if (tries > 0) {
                QTimer::singleShot(3000, this, [this, tries]() { awaitSignIn(tries - 1); });
            }
        });
        p->start(findClaude(readJson(homeFolder() + s("/panel.json")).value(s("claude")).toString()), {s("auth"), s("status"), s("--json")});
    }

    // Claude Code in a window of its own, where it has something to ask or to show.
    void console(const QStringList &args)
    {
        QProcess p;
        p.setProgram(findClaude(readJson(homeFolder() + s("/panel.json")).value(s("claude")).toString()));
        p.setArguments(args);
        p.setWorkingDirectory(room());
#ifdef Q_OS_WIN
        p.setCreateProcessArgumentsModifier([](QProcess::CreateProcessArguments *a) {
            a->flags |= CREATE_NEW_CONSOLE;
            a->startupInfo->dwFlags &= ~STARTF_USESTDHANDLES;
        });
#endif
        p.startDetached();
    }

    // ---- what Claude Code sends

    void handle(const QJsonObject &o)
    {
        const QString type = o.value(s("type")).toString();
        const QString parent = o.value(s("parent_tool_use_id")).toString();
        if (type == s("stream_event")) {
            if (parent.isEmpty()) {
                streamed(o.value(s("event")).toObject());
            }
        } else if (type == s("assistant")) {
            assistant(o, parent);
        } else if (type == s("user")) {
            const auto blocks = o.value(s("message")).toObject().value(s("content")).toArray();
            for (const QJsonValue &b : blocks) {
                if (b.toObject().value(s("type")).toString() == s("tool_result")) {
                    used(b.toObject());
                }
            }
        } else if (type == s("system")) {
            system(o);
        } else if (type == s("command_lifecycle")) {
            became(o.value(s("command_uuid")).toString(), o.value(s("state")).toString());
        } else if (type == s("control_request")) {
            asked(o);
        } else if (type == s("control_cancel_request")) {
            withdraw(o.value(s("request_id")).toString());
        } else if (type == s("rate_limit_event")) {
            const QJsonObject r = o.value(s("rate_limit_info")).toObject();
            if (r.value(s("status")).toString() == s("allowed_warning") && r.contains(s("utilization")) && !m_warned) {
                m_warned = true;
                add(new Rule(s("%1% of your plan's limit is used").arg(qRound(r.value(s("utilization")).toDouble() * 100)), page()));
            }
        } else if (type == s("result")) {
            result(o);
        }
    }
    bool m_warned{false};

    void system(const QJsonObject &o)
    {
        const QString kind = o.value(s("subtype")).toString();
        if (kind == s("init")) {
            m_exact = o.value(s("model")).toString();
            m_plugins.clear();
            const auto plugins = o.value(s("plugins")).toArray();
            for (const QJsonValue &v : plugins) {
                const QString name = v.toObject().value(s("name")).toString();
                if (!name.startsWith(s("cc-plugin-"))) { // parts of Claude Code itself
                    m_plugins << name;
                }
            }
            const auto servers = o.value(s("mcp_servers")).toArray();
            for (const QJsonValue &v : servers) {
                if (v.toObject().value(s("name")).toString() == s("kdenlive") && v.toObject().value(s("status")).toString() == s("failed") && !m_toolless) {
                    m_toolless = true;
                    note(s("Claude is here, but its Kdenlive tools did not start. Ask Claude Desktop to open Kdenlive again; "
                           "if that does not help, install Node.js from nodejs.org."), QString(), nullptr, true);
                }
            }
            if (m_talked || !m_from.isEmpty()) {
                setBusy(true);
            }
        } else if (kind == s("status") && o.value(s("status")).toString() == s("compacting")) {
            status(s("Making room: summing up what was said so far…"));
        } else if (kind == s("compact_boundary")) {
            add(new Rule(s("What was said before was summed up"), page()));
        } else if (kind == s("api_retry")) {
            const int wait = o.value(s("retry_delay_ms")).toInt() / 1000;
            status(s("Claude is busy. Trying again") + (wait > 1 ? s(" in %1 s…").arg(wait) : s("…")));
        } else if (kind == s("task_started") && m_helpers) {
            m_helpers->task(o.value(s("tool_use_id")).toString(), o.value(s("task_id")).toString());
        } else if (kind == s("thinking_tokens")) {
            status(s("Thinking…"));
        }
    }
    bool m_toolless{false};

    // The answer while it is being written.
    void streamed(const QJsonObject &e)
    {
        const QString kind = e.value(s("type")).toString();
        const int at = e.value(s("index")).toInt();
        if (kind == s("message_start")) {
            running();
            m_streamed << e.value(s("message")).toObject().value(s("id")).toString();
            m_writing.clear();
        } else if (kind == s("content_block_start")) {
            const QJsonObject b = e.value(s("content_block")).toObject();
            const QString what = b.value(s("type")).toString();
            if (what == s("text")) {
                m_reply = nullptr;
            } else if (what == s("tool_use")) {
                begun();
                const QString id = b.value(s("id")).toString();
                m_writing.insert(at, id);
                m_partial.insert(id, QString());
                call(id, b.value(s("name")).toString(), {}, QString());
                draft(id, {{s("tool"), b.value(s("name")).toString()}});
            }
        } else if (kind == s("content_block_delta")) {
            const QJsonObject d = e.value(s("delta")).toObject();
            const QString what = d.value(s("type")).toString();
            if (what == s("text_delta")) {
                begun();
                status(s("Writing…"));
                replyPiece(d.value(s("text")).toString());
            } else if (what == s("input_json_delta") && m_writing.contains(at)) {
                const QString id = m_writing.value(at);
                const QString piece = d.value(s("partial_json")).toString();
                m_partial[id] += piece;
                forming(id);
                draft(id, {{s("more"), piece}});
            }
        } else if (kind == s("content_block_stop") && m_writing.contains(at)) {
            draft(m_writing.take(at), {{s("end"), true}});
        }
    }

    // The server points at the place while Claude is still writing the edit.
    void draft(const QString &id, QJsonObject news)
    {
        if (m_crew && m_tools.value(id).startsWith(s(SERVER))) {
            news.insert(s("do"), s("draft"));
            news.insert(s("call"), id);
            m_crew->draft(news);
        }
    }

    // What can already be said about a call that is not finished.
    void forming(const QString &id)
    {
        static const QRegularExpression known(s("\"(label|name|do|description|query|section|skill)\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\""));
        QJsonObject in;
        auto all = known.globalMatch(m_partial.value(id).left(4000));
        while (all.hasNext()) {
            const auto m = all.next();
            if (!in.contains(m.captured(1))) {
                in.insert(m.captured(1), m.captured(2));
            }
        }
        if (!in.isEmpty()) {
            call(id, m_tools.value(id), in, QString());
        }
    }
    QHash<QString, QString> m_tools; // by the id of a call: which tool

    void assistant(const QJsonObject &o, const QString &parent)
    {
        const QJsonObject m = o.value(s("message")).toObject();
        const QString error = o.value(s("error")).toString();
        const auto blocks = m.value(s("content")).toArray();
        for (const QJsonValue &v : blocks) {
            const QJsonObject b = v.toObject();
            const QString what = b.value(s("type")).toString();
            if (what == s("tool_use")) {
                begun();
                call(b.value(s("id")).toString(), b.value(s("name")).toString(), b.value(s("input")).toObject(), parent);
            } else if (what == s("text") && parent.isEmpty() && !m_streamed.contains(m.value(s("id")).toString())) {
                const QString text = b.value(s("text")).toString();
                if (error == s("authentication_failed")) {
                    m_outbox = m_unanswered + m_outbox;
                    m_unanswered.clear();
                    signedOut();
                    return;
                }
                if (!error.isEmpty()) {
                    note(text, QString(), nullptr, true);
                } else {
                    replyPiece(text);
                    m_reply = nullptr;
                }
            }
        }
    }

    void begun()
    {
        m_answered = true;
        settled();
    }

    void settled()
    {
        m_unanswered.removeIf([this](const Waiting &w) { return w.taken || !m_tells; });
    }

    // What became of a message: it waits while Claude is busy, is taken up, is done.
    void became(const QString &id, const QString &state)
    {
        m_tells = true;
        if (state == s("started")) {
            running();
            for (Waiting &w : m_unanswered) {
                w.taken = w.taken || w.id == id;
            }
        } else if (state != s("queued")) {
            const bool waited = m_unanswered.removeIf([&id](const Waiting &w) { return w.id == id; }) > 0;
            if (waited && !m_running && m_unanswered.isEmpty() && m_outbox.isEmpty()) {
                setBusy(false);
            }
        }
    }

    void running()
    {
        m_running = true;
        if (!m_busy) {
            setBusy(true);
        }
    }

    // "Cuts: tighten the opening" is a helper called Cuts who tightens the opening.
    void helper(const QString &id, const QJsonObject &in)
    {
        const QString about = in.value(s("description")).toString().simplified();
        const QString name = about.section(QLatin1Char(':'), 0, 0).trimmed();
        const bool named = about.contains(QLatin1Char(':')) && !name.isEmpty() && name.size() <= 24;
        if (about.isEmpty() || (m_helpers && m_helpers->has(id))) {
            return;
        }
        if (!m_helpers || !m_helpers->working()) {
            ungreet();
            m_helpers = add(new Helpers(page()));
            m_helpers->stop = [this](const QString &task) { m_claude.ask({{s("subtype"), s("stop_task")}, {s("task_id"), task}}); };
        }
        const QString kind = in.value(s("subagent_type")).toString();
        QString who = named ? name : kind.isEmpty() || kind == s("general-purpose") ? s("Helper") : kind;
        who = who.left(1).toUpper() + who.mid(1);
        const QStringList taken = m_helperNames.values();
        for (int n = 2; taken.contains(who); ++n) {
            who = who.section(QLatin1Char(' '), 0, -1).remove(QRegularExpression(s(" \\d+$"))) + s(" %1").arg(n);
        }
        m_helperNames.insert(id, who);
        const QString job = named ? about.section(QLatin1Char(':'), 1).trimmed() : about;
        m_helpers->add(id, who, job, m_crew ? m_crew->colorOf(who) : Look::now().accent);
        m_steps = nullptr;
        m_reply = nullptr;
        status(s("Helpers are at work…"));
        if (m_crew) {
            m_crew->say(who, s("getting ready…"));
            m_crew->draft({{s("do"), s("helper")}, {s("who"), who}, {s("what"), job}});
        }
    }
    QHash<QString, QString> m_helperNames;

    // Claude, or a helper of it, uses a tool. Comes again when more is known about the same call.
    void call(const QString &id, const QString &tool, const QJsonObject &in, const QString &parent)
    {
        m_tools.insert(id, tool);
        if (tool == s("Agent") || tool == s("Task")) {
            // One with a name can show itself while its task is still being written.
            if (parent.isEmpty() && (in.contains(s("prompt")) || in.value(s("description")).toString().contains(QLatin1Char(':')))) {
                helper(id, in);
            }
            return;
        }
        const Named what = nameStep(tool, in);
        const QString who = m_helperNames.value(parent);
        if (!who.isEmpty()) {
            m_owners.insert(id, who);
            m_parents.insert(id, parent);
            if (m_helpers) {
                m_helpers->doing(parent, what.text);
                m_helpers->stepped(parent, what.text);
            }
            if (m_crew) {
                m_crew->say(who, what.text);
            }
            return;
        }
        m_owners.insert(id, s("Claude"));
        if (tool == s("AskUserQuestion")) {
            return; // its card says it all
        }
        const auto known = std::find_if(m_groups.crbegin(), m_groups.crend(), [&id](const QPointer<Steps> &g) { return g && g->has(id); });
        if (known != m_groups.crend()) {
            (*known)->rename(id, what.icon, what.text);
        } else {
            steps()->add(id, what.icon, what.text);
            status(s("Working…"));
        }
    }

    // News from a step while it runs: what the pointer says, and how far a graphic is.
    void told(const QString &call, const QString &who, const QJsonObject &news)
    {
        const QString key = news.value(s("key")).toString();
        if (!key.isEmpty()) {
            m_keys.insert(key, call);
        }
        const double share = news.value(s("progress")).toDouble(-1);
        const QString say = news.value(s("say")).toString();
        const QString parent = m_parents.value(call);
        if (!parent.isEmpty() && m_helpers) {
            if (!say.isEmpty()) {
                m_helpers->doing(parent, say, share);
            }
        } else if (m_steps && m_steps->has(call)) {
            m_steps->along(call, share >= 0 ? s("%1%").arg(qRound(share * 100)) : QString());
        }
        Q_UNUSED(who)
    }

    void used(const QJsonObject &r)
    {
        const QString id = r.value(s("tool_use_id")).toString();
        const bool ok = !r.value(s("is_error")).toBool();
        QString text = r.value(s("content")).toString();
        QList<QPixmap> pictures;
        const auto parts = r.value(s("content")).toArray();
        for (const QJsonValue &v : parts) {
            const QJsonObject p = v.toObject();
            if (p.value(s("type")).toString() == s("text")) {
                text += (text.isEmpty() ? QString() : s("\n")) + p.value(s("text")).toString();
            } else if (p.value(s("type")).toString() == s("image")) {
                const QJsonObject from = p.value(s("source")).toObject();
                QPixmap x;
                if (x.loadFromData(QByteArray::fromBase64(from.value(s("data")).toString().toLatin1()))) {
                    pictures << x;
                }
            }
        }
        if (m_drawn.contains(id) && ok) {
            pictures << m_drawn.take(id);
        }
        if (m_helperNames.contains(id)) {
            if (m_helpers && m_helpers->has(id)) {
                m_helpers->done(id, ok, !ok && m_stopping ? QString() : report(text)); // when stopped, its text is for Claude
                if (!m_helpers->working()) {
                    status(s("Thinking…"));
                }
            }
            if (m_crew) {
                m_crew->rest(m_helperNames.value(id), ok ? s("✓ done") : s("stopped"));
            }
            return;
        }
        const QString parent = m_parents.take(id);
        if (!parent.isEmpty()) {
            if (m_helpers) {
                m_helpers->doing(parent, s("thinking…"));
            }
            if (m_crew) {
                m_crew->say(m_helperNames.value(parent), s("thinking…"));
            }
            // What a helper drew is worth seeing too.
            if (!pictures.isEmpty() && m_tools.value(id).endsWith(s("graphic"))) {
                steps()->add(id, Icon::Picture, m_helperNames.value(parent) + s(" drew a graphic"));
                m_steps->done(id, ok, QString());
                m_steps->show(pictures.last());
            }
            return;
        }
        for (const QPointer<Steps> &g : std::as_const(m_groups)) {
            if (g && g->has(id)) {
                g->done(id, ok, text);
                for (const QPixmap &p : std::as_const(pictures)) {
                    g->show(p);
                }
                break;
            }
        }
        status(s("Thinking…"));
    }

    // What a helper reported, without the words Claude Code puts around it for Claude.
    static QString report(QString t)
    {
        static const QRegularExpression head(s("^.*The report follows:\\s*"), QRegularExpression::DotMatchesEverythingOption);
        static const QRegularExpression tail(s("\\n\\s*agentId: .*$"), QRegularExpression::DotMatchesEverythingOption);
        return t.remove(head).remove(tail).trimmed();
    }

    void closeAll(bool ok)
    {
        for (const QPointer<Steps> &g : std::as_const(m_groups)) {
            if (g) {
                g->close(ok);
            }
        }
        if (m_helpers) {
            m_helpers->close(ok);
        }
        for (const QString &id : m_questions.keys()) {
            withdraw(id);
        }
        for (const QString &id : m_partial.keys()) {
            draft(id, {{s("dropped"), true}}); // what was announced and never made; the rest has landed
        }
        m_partial.clear();
        m_writing.clear();
        if (m_crew) {
            m_crew->finish();
        }
    }

    void result(const QJsonObject &o)
    {
        const bool bad = o.value(s("is_error")).toBool();
        QString text = o.value(s("result")).toString();
        const auto errors = o.value(s("errors")).toArray();
        for (const QJsonValue &e : errors) {
            text += (text.isEmpty() ? QString() : s(" ")) + e.toString();
        }
        const bool byUser = std::exchange(m_stopping, false);
        m_running = false;
        if (bad && !byUser && lost(text)) {
            return;
        }
        const QString session = o.value(s("session_id")).toString();
        if (!session.isEmpty() && !(bad && !m_answered)) {
            m_session = session;
        }
        const bool shown = m_signedOut || !m_answered;
        closeAll(!bad && !byUser);
        m_reply = nullptr;
        m_steps = nullptr;
        settled();
        m_helperNames.clear();
        const QList<Waiting> next = m_unanswered + m_outbox;
        setBusy(!next.isEmpty());
        status(s("Thinking…"));
        if (byUser) {
            QWidget *rule = add(new Rule(s("Stopped"), page()));
            if (!next.isEmpty() && next.first().bubble) { // it belongs before what is answered now
                m_log->removeWidget(rule);
                m_log->insertWidget(m_log->indexOf(next.first().bubble), rule);
            }
        } else if (bad && !shown) {
            explain(text.trimmed());
        }
        keep();
        deliver();
    }

    // ---- questions: Claude wants to do something it may not do by itself, or wants to know something

    void asked(const QJsonObject &o)
    {
        const QString id = o.value(s("request_id")).toString();
        const QJsonObject rq = o.value(s("request")).toObject();
        const QString kind = rq.value(s("subtype")).toString();
        if (kind == s("elicitation")) {
            elicit(id, rq);
            return;
        }
        if (kind != s("can_use_tool")) {
            m_claude.refuse(id, s("Not supported by the Kdenlive panel."));
            return;
        }
        const QString tool = rq.value(s("tool_name")).toString();
        const QJsonObject in = rq.value(s("input")).toObject();
        if (tool == s("AskUserQuestion")) {
            choose(id, in);
            return;
        }
        if (tool == s("Read") && m_given.contains(QDir::cleanPath(in.value(s("file_path")).toString()))) {
            m_claude.answer(id, {{s("behavior"), s("allow")}, {s("updatedInput"), in}});
            return;
        }
        allow(id, tool, in, rq);
    }

    void park(const QString &id, Card *c)
    {
        add(c);
        m_questions.insert(id, c);
        m_steps = nullptr;
        m_reply = nullptr;
        m_follow = true;
        status(s("Waiting for your answer…"));
    }

    void allow(const QString &id, const QString &tool, const QJsonObject &in, const QJsonObject &rq)
    {
        auto *c = new Card(page(), Look::now().accent);
        const Named n = nameStep(tool, in);
        const QString title = rq.value(s("title")).toString();
        const QString who = m_helperNames.value(m_parents.value(rq.value(s("tool_use_id")).toString()));
        QFont bold = font();
        bold.setWeight(QFont::DemiBold);
        c->words(title.isEmpty() ? s("Allow ") + (who.isEmpty() ? s("Claude") : who) + s(" to use this?") : title)->setFont(bold);
        c->words(n.text);
        const QString about = rq.value(s("description")).toString();
        QString details = in.contains(s("command"))   ? in.value(s("command")).toString()
            : in.contains(s("file_path"))             ? QDir::toNativeSeparators(in.value(s("file_path")).toString())
            : in.contains(s("url"))                   ? in.value(s("url")).toString()
                                                      : QString::fromUtf8(QJsonDocument(in).toJson()).trimmed();
        const auto path = [](QString p) { return QDir::cleanPath(QDir::fromNativeSeparators(p.startsWith(QLatin1Char('~')) ? p.replace(0, 1, QDir::homePath()) : p)); };
        if (!about.isEmpty() && about != n.text && path(about) != path(details)) {
            c->words(about, true);
        }
        if (details != s("{}")) {
            const QStringList lines = details.split(QLatin1Char('\n'));
            if (lines.size() > 10 || details.size() > 700) {
                details = lines.mid(0, 10).join(QLatin1Char('\n')).left(700) + s("\n…");
            }
            auto *d = new Prose(c, Look::now().soft);
            d->say(s("```\n") + details.replace(s("```"), s("'''")) + s("\n```"));
            c->column->addWidget(d);
        }
        const QJsonArray wider = rq.value(s("suppress_always_allow_rule")).toBool() ? QJsonArray() : rq.value(s("permission_suggestions")).toArray();
        auto *h = c->row();
        auto *yes = new Pill(s("Allow once"), Pill::Solid, c);
        yes->setObjectName(s("claude_allow"));
        QObject::connect(yes, &QAbstractButton::clicked, this, [this, id, in]() { decide(id, {{s("behavior"), s("allow")}, {s("updatedInput"), in}}); });
        h->addWidget(yes);
        if (!wider.isEmpty()) {
            auto *always = new Pill(s("Always allow"), Pill::Outline, c);
            QObject::connect(always, &QAbstractButton::clicked, this, [this, id, in, wider]() {
                decide(id, {{s("behavior"), s("allow")}, {s("updatedInput"), in}, {s("updatedPermissions"), wider}});
            });
            h->addWidget(always);
        }
        auto *no = new Pill(s("Don't allow"), Pill::Quiet, c);
        QObject::connect(no, &QAbstractButton::clicked, this, [this, id]() {
            decide(id, {{s("behavior"), s("deny")}, {s("message"), s("The user did not allow this.")}});
        });
        h->addWidget(no);
        h->addStretch();
        park(id, c);
    }

    // Questions with ready answers. Something else can be written underneath.
    void choose(const QString &id, const QJsonObject &in)
    {
        auto *c = new Card(page(), Look::now().accent);
        auto answers = std::make_shared<QMap<QString, QStringList>>();
        const auto questions = in.value(s("questions")).toArray();
        const int wanted = int(questions.size());
        const auto finish = [this, id, in, answers]() {
            m_inWords.remove(id);
            QJsonObject said;
            for (auto it = answers->cbegin(); it != answers->cend(); ++it) {
                said.insert(it.key(), it.value().join(s(", ")));
            }
            QJsonObject out = in;
            out.insert(s("answers"), said);
            decide(id, {{s("behavior"), s("allow")}, {s("updatedInput"), out}});
            QStringList words;
            for (const QStringList &a : std::as_const(*answers)) {
                words << a.join(s(", "));
            }
            words.removeDuplicates(); // one sentence can answer all of them
            userSaid(words.join(QLatin1Char('\n')), {});
        };
        bool several = wanted > 1;
        QFont bold = font();
        bold.setWeight(QFont::DemiBold);
        for (const QJsonValue &v : questions) {
            const QJsonObject q = v.toObject();
            const QString question = q.value(s("question")).toString();
            const bool many = q.value(s("multiSelect")).toBool();
            several = several || many;
            c->words(question)->setFont(bold);
            auto group = std::make_shared<QList<QPointer<Choice>>>();
            const auto options = q.value(s("options")).toArray();
            for (const QJsonValue &w : options) {
                const QString l = w.toObject().value(s("label")).toString();
                auto *b = new Choice(l, w.toObject().value(s("description")).toString(), c);
                b->setCheckable(true);
                *group << b;
                QObject::connect(b, &QAbstractButton::clicked, this, [=](bool on) {
                    if (many) {
                        QStringList &a = (*answers)[question];
                        on ? a.append(l) : void(a.removeAll(l));
                        return;
                    }
                    (*answers)[question] = QStringList{l};
                    for (const auto &other : std::as_const(*group)) {
                        if (other) {
                            other->setChecked(other->text() == l);
                        }
                    }
                    if (wanted == 1) {
                        finish();
                    }
                });
                c->column->addWidget(b);
            }
        }
        auto *own = new QLineEdit(c);
        own->setPlaceholderText(s("Or write your own answer"));
        own->setFrame(false);
        c->column->addWidget(own);
        // Written words answer what has not been picked; with everything picked they are a remark.
        const auto written = [=](const QString &text) {
            QStringList open;
            for (const QJsonValue &v : questions) {
                const QString q = v.toObject().value(s("question")).toString();
                if (answers->value(q).isEmpty()) {
                    open << q;
                }
            }
            for (const QString &q : std::as_const(open)) {
                (*answers)[q] = QStringList{text};
            }
            if (open.isEmpty()) {
                (*answers)[questions.last().toObject().value(s("question")).toString()] << text;
            }
        };
        m_inWords.insert(id, [=](const QString &text) {
            written(text);
            finish();
        });
        QObject::connect(own, &QLineEdit::returnPressed, this, [=]() {
            if (!own->text().trimmed().isEmpty()) {
                written(own->text().trimmed());
                finish();
            }
        });
        if (several) {
            auto *h = c->row();
            auto *go = new Pill(s("Send answers"), Pill::Solid, c);
            QObject::connect(go, &QAbstractButton::clicked, this, [=]() {
                if (!own->text().trimmed().isEmpty()) {
                    written(own->text().trimmed());
                }
                finish();
            });
            h->addWidget(go);
            h->addStretch();
        }
        park(id, c);
    }

    // A connector needs something from the user itself: a page to visit, or a few fields.
    void elicit(const QString &id, const QJsonObject &rq)
    {
        auto *c = new Card(page(), Look::now().accent);
        QFont bold = font();
        bold.setWeight(QFont::DemiBold);
        const QString title = rq.value(s("title")).toString();
        c->words(title.isEmpty() ? connectorName(rq.value(s("mcp_server_name")).toString()) + s(" asks") : title)->setFont(bold);
        c->words(rq.value(s("message")).toString());
        const bool web = rq.value(s("mode")).toString() == s("url");
        auto fields = std::make_shared<QMap<QString, std::function<QJsonValue()>>>();
        const QJsonObject wanted = rq.value(s("requested_schema")).toObject().value(s("properties")).toObject();
        for (auto it = wanted.begin(); it != wanted.end() && !web; ++it) {
            const QJsonObject f = it.value().toObject();
            const QString kind = f.value(s("type")).toString();
            const QString name = f.value(s("title")).toString(it.key());
            if (kind == s("boolean")) {
                auto *h = c->row();
                h->addWidget(new QLabel(name, c), 1);
                auto *t = new Toggle(c);
                t->setChecked(f.value(s("default")).toBool());
                h->addWidget(t);
                fields->insert(it.key(), [t]() { return QJsonValue(t->isChecked()); });
            } else {
                const auto options = f.value(s("enum")).toArray();
                QStringList names;
                for (const QJsonValue &e : options) {
                    names << e.toString();
                }
                c->words(name + (names.isEmpty() ? QString() : s(" (") + names.join(s(", ")) + s(")")), true);
                auto *e = new QLineEdit(f.value(s("default")).toVariant().toString(), c);
                c->column->addWidget(e);
                fields->insert(it.key(), [e, kind]() {
                    return kind == s("number") || kind == s("integer") ? QJsonValue(e->text().toDouble()) : QJsonValue(e->text());
                });
            }
        }
        auto *h = c->row();
        if (web) {
            const QUrl u(rq.value(s("url")).toString());
            c->words(u.host(), true);
            auto *open = new Pill(s("Open the page"), Pill::Outline, c);
            QObject::connect(open, &QAbstractButton::clicked, this, [u]() {
                if (u.scheme() == s("https")) {
                    QDesktopServices::openUrl(u);
                }
            });
            h->addWidget(open);
        }
        auto *yes = new Pill(web ? s("Done") : s("Confirm"), Pill::Solid, c);
        QObject::connect(yes, &QAbstractButton::clicked, this, [this, id, fields]() {
            QJsonObject content;
            for (auto it = fields->cbegin(); it != fields->cend(); ++it) {
                content.insert(it.key(), it.value()());
            }
            decide(id, {{s("action"), s("accept")}, {s("content"), content}});
        });
        h->addWidget(yes);
        auto *no = new Pill(s("Decline"), Pill::Quiet, c);
        QObject::connect(no, &QAbstractButton::clicked, this, [this, id]() { decide(id, {{s("action"), s("decline")}}); });
        h->addWidget(no);
        h->addStretch();
        park(id, c);
    }

    void decide(const QString &id, const QJsonObject &answer)
    {
        m_claude.answer(id, answer);
        withdraw(id);
        status(s("Thinking…"));
    }

    void withdraw(const QString &id)
    {
        m_inWords.remove(id);
        if (QWidget *f = m_questions.take(id)) {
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
    QPointer<QMainWindow> m_window;
    QPointer<QDockWidget> m_dock;
    QPointer<QAction> m_inside; // shows and hides it
    QPointer<Crew> m_crew;
    QPointer<Beside> m_beside;
    QPointer<QToolButton> m_button;
    QPointer<Hint> m_hint;

    // Claude Desktop's own window at the side, or this add-on's chat inside Kdenlive.
    void fill(QMenu *menu)
    {
        menu->clear();
        if (m_beside->state() == Beside::Together) {
            QObject::connect(menu->addAction(s("Let Claude's window go")), &QAction::triggered, m_beside, [this]() { m_beside->letGo(); });
        } else {
            QObject::connect(menu->addAction(s("Put a Claude chat beside Kdenlive…")), &QAction::triggered, m_beside, [this]() {
                m_beside->wait();
                hint();
            });
        }
        const auto open = Desk::windows();
        if (!open.isEmpty()) {
            menu->addSection(s("Claude windows"));
        }
        for (const Desk::Found &f : open) {
            QString title = f.title.isEmpty() ? s("Claude") : f.title;
            QAction *a = menu->addAction(title.replace(QLatin1Char('&'), s("&&")));
            a->setCheckable(true);
            a->setChecked(f.id == m_beside->claude());
            QObject::connect(a, &QAction::triggered, m_beside, [this, f]() { m_beside->take(f.id); });
        }
        menu->addSeparator();
        menu->addAction(m_inside);
    }

    void hint()
    {
        delete m_hint;
        if (m_beside->state() != Beside::Waiting) {
            return;
        }
        m_hint = new Hint(m_window);
        m_hint->chosen = [this](quintptr w) { m_beside->take(w); };
        m_hint->refused = [this]() { m_beside->dontWait(); };
        m_hint->open(m_button);
    }

    QJsonObject wanted()
    {
        if (!Desk::can) {
            return {};
        }
        if (m_beside->state() == Beside::Together) {
            return {{s("state"), s("there")}, {s("title"), m_beside->title()}};
        }
        if (m_beside->declined()) {
            return {{s("state"), s("declined")}};
        }
        if (m_beside->state() == Beside::Alone) {
            m_beside->wait();
        }
        // Claude may be able to open that window by itself, and then nobody has to read this.
        QTimer::singleShot(8000, m_beside, [this]() {
            if (!m_hint) {
                hint();
            }
        });
        return {{s("state"), s("waiting")}, {s("windows"), Desk::windows().size()}};
    }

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
        m_window = w;
        m_crew = new Crew(w);
        new Hands(m_crew);
        m_dock = new QDockWidget(s("Claude"), w);
        m_dock->setObjectName(s("claude_chat_dock"));
        m_dock->setAllowedAreas(Qt::LeftDockWidgetArea | Qt::RightDockWidgetArea);
        auto *panel = new Panel(m_crew);
        m_dock->setWidget(panel);
        w->addDockWidget(Qt::RightDockWidgetArea, m_dock);
        w->resizeDocks({m_dock}, {380}, Qt::Horizontal);
        m_beside = new Beside(w);
        m_beside->changed = [this]() {
            if (m_beside->state() != Beside::Waiting && m_hint) {
                m_hint->hide();
                m_hint->deleteLater();
            }
        };
        m_crew->beside = [this]() { return wanted(); };
        m_dock->setVisible(m_beside->inside());
        // Claude must stop with Kdenlive, before the widgets are taken apart.
        QObject::connect(qApp, &QCoreApplication::aboutToQuit, m_dock, [this]() { delete m_dock->widget(); });

        // The dock's own action takes the dock's title for its text; this one says what it is.
        m_inside = new QAction(Desk::can ? s("Chat inside Kdenlive") : s("Claude chat"), m_dock);
        m_inside->setToolTip(s("Show or hide the chat of this add-on"));
        m_inside->setCheckable(true);
        m_inside->setChecked(m_beside->inside());
        QObject::connect(m_dock->toggleViewAction(), &QAction::toggled, m_inside, &QAction::setChecked);
        QObject::connect(m_inside, &QAction::triggered, panel, [this, panel](bool on) {
            m_beside->inside(on);
            m_dock->setVisible(on);
            if (on) {
                if (m_hint) {
                    m_hint->hide(); // the user has chosen the other chat
                }
                m_dock->raise();
                panel->focusInput();
            }
        });
        const auto bars = w->findChildren<QToolBar *>();
        for (QToolBar *b : bars) {
            if (b->objectName() == s("mainToolBar")) {
                auto *t = new QToolButton(b);
                t->setObjectName(s("claude_chat_toggle"));
                if (Desk::can) {
                    auto *menu = new QMenu(t);
                    menu->setObjectName(s("claude_chat_menu"));
                    QObject::connect(menu, &QMenu::aboutToShow, m_beside, [this, menu]() { fill(menu); });
                    t->setText(s("Claude chat"));
                    t->setToolTip(s("A Claude Desktop chat beside Kdenlive, or the chat inside it"));
                    t->setMenu(menu);
                    t->setPopupMode(QToolButton::InstantPopup);
                    m_button = t;
                } else {
                    t->setDefaultAction(m_inside);
                }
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
