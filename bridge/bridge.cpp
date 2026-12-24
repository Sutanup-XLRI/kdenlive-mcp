// SPDX-License-Identifier: GPL-3.0-or-later
//
// Claude bridge for Kdenlive.
//
// A Qt "generic" plugin. Qt loads it into an unmodified Kdenlive when these two
// variables are set at launch:
//     QT_PLUGIN_PATH=<dir containing generic/claudebridge.dll>
//     QT_QPA_GENERIC_PLUGINS=claudebridge
//
// Inside Kdenlive it opens a local socket (a named pipe on Windows) that only the
// current user can open, and answers newline-delimited JSON requests. Everything it
// does goes through methods Kdenlive itself exposes to its QML timeline, on the GUI
// thread, so edits show immediately and land on Kdenlive's own undo stack.
//
// It uses public Qt API only, so one binary serves several Kdenlive releases.

#include "loading.h"
#include "start.h"

#include <QAbstractButton>
#include <QAbstractItemModel>
#include <QAbstractItemView>
#include <QAbstractProxyModel>
#include <QAction>
#include <QApplication>
#include <QBuffer>
#include <QCheckBox>
#include <QClipboard>
#include <QColor>
#include <QComboBox>
#include <QDialogButtonBox>
#include <QDir>
#include <QDockWidget>
#include <QDoubleSpinBox>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QFontDatabase>
#include <QGenericPlugin>
#include <QHeaderView>
#include <QImage>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLabel>
#include <QLineEdit>
#include <QDateTime>
#include <QUuid>
#include <QLibrary>
#include <QLocalServer>
#include <QLocalSocket>
#include <QMainWindow>
#include <QMetaMethod>
#include <QMimeData>
#include <QPainter>
#include <QPainterPath>
#include <QPoint>
#include <QPointer>
#include <QProgressDialog>
#include <QPushButton>
#include <QQmlContext>
#include <QQmlEngine>
#include <QQmlExpression>
#include <QQuickItem>
#include <QQuickWidget>
#include <QRadioButton>
#include <QSpinBox>
#include <QStandardPaths>
#include <QStatusBar>
#include <QTimer>
#include <QToolBar>
#include <QToolButton>
#include <QTreeView>
#include <QUndoGroup>
#include <QUndoStack>
#include <QUndoView>
#include <QUrl>

#include <functional>
#include <memory>
#include <utility>
#include <vector>

static const char *BRIDGE_VERSION = "1.0.0";
static const int PROTOCOL = 1;
// A client that goes quiet in the middle of an edit gets it rolled back.
static const int TRANSACTION_IDLE_MS = 3000;

struct BridgeError
{
    QString code;
    QString message;
};

[[noreturn]] static void fail(const QString &code, const QString &message)
{
    throw BridgeError{code, message};
}

// ---------------------------------------------------------------- JSON <-> Qt

static QJsonValue toJson(const QVariant &v)
{
    if (!v.isValid() || v.isNull()) {
        return QJsonValue::Null;
    }
    const int t = v.typeId();
    switch (t) {
    case QMetaType::Bool:
        return v.toBool();
    case QMetaType::Int:
    case QMetaType::UInt:
    case QMetaType::Short:
    case QMetaType::UShort:
    case QMetaType::Long:
    case QMetaType::ULong:
    case QMetaType::LongLong:
    case QMetaType::ULongLong:
        return QJsonValue(v.toLongLong());
    case QMetaType::Double:
    case QMetaType::Float: {
        const double d = v.toDouble();
        return qIsFinite(d) ? QJsonValue(d) : QJsonValue::Null;
    }
    case QMetaType::QString:
        return v.toString();
    case QMetaType::QByteArray:
        return QString::fromUtf8(v.toByteArray());
    case QMetaType::QColor:
        return v.value<QColor>().name(QColor::HexArgb);
    case QMetaType::QUrl:
        return v.toUrl().toString();
    case QMetaType::QUuid:
        return v.toString();
    case QMetaType::QPoint: {
        const QPoint p = v.toPoint();
        return QJsonObject{{QStringLiteral("x"), p.x()}, {QStringLiteral("y"), p.y()}};
    }
    case QMetaType::QStringList:
        return QJsonArray::fromStringList(v.toStringList());
    case QMetaType::QVariantList: {
        QJsonArray a;
        const QVariantList l = v.toList();
        for (const QVariant &x : l) {
            a.append(toJson(x));
        }
        return a;
    }
    case QMetaType::QVariantMap: {
        QJsonObject o;
        const QVariantMap m = v.toMap();
        for (auto it = m.cbegin(); it != m.cend(); ++it) {
            o.insert(it.key(), toJson(it.value()));
        }
        return o;
    }
    default:
        break;
    }
    if (v.metaType().flags() & QMetaType::PointerToQObject) {
        const QObject *o = v.value<QObject *>();
        return o ? QJsonValue(QStringLiteral("<%1>").arg(QString::fromLatin1(o->metaObject()->className()))) : QJsonValue::Null;
    }
    if (v.metaType() == QMetaType::fromType<QList<int>>()) {
        QJsonArray a;
        const auto l = v.value<QList<int>>();
        for (int x : l) {
            a.append(x);
        }
        return a;
    }
    if (v.metaType().flags() & QMetaType::IsEnumeration) {
        return v.toInt();
    }
    if (v.canConvert<QVariantList>()) {
        return toJson(QVariant(v.toList()));
    }
    if (v.canConvert<QString>()) {
        return v.toString();
    }
    return QStringLiteral("<%1>").arg(QString::fromLatin1(v.typeName()));
}

// Build a QVariant that holds exactly `type`, ready to be passed by address.
static bool toArgument(const QJsonValue &j, QMetaType type, QVariant &out)
{
    const int id = type.id();
    if (id == QMetaType::QVariant) {
        out = j.toVariant();
        return true;
    }
    if (type == QMetaType::fromType<QList<int>>()) {
        if (!j.isArray()) {
            return false;
        }
        QList<int> l;
        const QJsonArray a = j.toArray();
        for (const QJsonValue &x : a) {
            l << x.toInt();
        }
        out = QVariant::fromValue(l);
        return true;
    }
    if (id == QMetaType::QStringList) {
        if (!j.isArray()) {
            return false;
        }
        QStringList l;
        const QJsonArray a = j.toArray();
        for (const QJsonValue &x : a) {
            l << x.toVariant().toString();
        }
        out = l;
        return true;
    }
    if (type == QMetaType::fromType<QList<QUrl>>()) {
        QList<QUrl> l;
        const QJsonArray a = j.toArray();
        for (const QJsonValue &x : a) {
            l << QUrl::fromLocalFile(x.toString());
        }
        out = QVariant::fromValue(l);
        return true;
    }
    if (type == QMetaType::fromType<QMap<QString, QString>>()) {
        QMap<QString, QString> m;
        const QJsonObject o = j.toObject();
        for (auto it = o.begin(); it != o.end(); ++it) {
            m.insert(it.key(), it.value().toVariant().toString());
        }
        out = QVariant::fromValue(m);
        return true;
    }
    if (type == QMetaType::fromType<QMap<int, QString>>()) {
        QMap<int, QString> m;
        const QJsonObject o = j.toObject();
        for (auto it = o.begin(); it != o.end(); ++it) {
            m.insert(it.key().toInt(), it.value().toString());
        }
        out = QVariant::fromValue(m);
        return true;
    }
    if (id == QMetaType::QUrl) {
        const QString s = j.toString();
        out = s.startsWith(QLatin1String("file:")) ? QUrl(s) : QUrl::fromLocalFile(s);
        return true;
    }
    if (id == QMetaType::QPoint) {
        const QJsonObject o = j.toObject();
        out = QPoint(o.value(QStringLiteral("x")).toInt(), o.value(QStringLiteral("y")).toInt());
        return j.isObject();
    }
    if (id == QMetaType::Int && !j.isDouble()) {
        return false;
    }
    if (id == QMetaType::Double && !j.isDouble()) {
        return false;
    }
    if (id == QMetaType::Bool && !j.isBool()) {
        return false;
    }
    if (type.flags() & QMetaType::IsEnumeration) {
        if (!j.isDouble() || type.sizeOf() != sizeof(int)) {
            return false;
        }
        const int value = j.toInt();
        out = QVariant(type, &value);
        return true;
    }
    QVariant v = j.toVariant();
    if (!v.canConvert(type) || !v.convert(type)) {
        return false;
    }
    out = v;
    return true;
}

// ---------------------------------------------------------------- finding Kdenlive's objects

static bool isA(const QObject *o, const char *className)
{
    for (const QMetaObject *m = o->metaObject(); m; m = m->superClass()) {
        if (qstrcmp(m->className(), className) == 0) {
            return true;
        }
    }
    return false;
}

static QMainWindow *mainWindow()
{
    const auto tops = QApplication::topLevelWidgets();
    for (QWidget *w : tops) {
        if (isA(w, "MainWindow")) {
            return qobject_cast<QMainWindow *>(w);
        }
    }
    return nullptr;
}

static QMainWindow *requireMainWindow()
{
    QMainWindow *w = mainWindow();
    if (!w || !w->isVisible()) {
        fail(QStringLiteral("not_ready"), QStringLiteral("Kdenlive is still starting, or its main window is not open yet."));
    }
    return w;
}

static QList<QObject *> descendants(QObject *root, const char *className)
{
    QList<QObject *> found;
    const auto all = root->findChildren<QObject *>();
    for (QObject *o : all) {
        if (isA(o, className)) {
            found << o;
        }
    }
    return found;
}

static QQuickWidget *findTimelineWidget()
{
    QQuickWidget *fallback = nullptr;
    const auto list = descendants(requireMainWindow(), "TimelineWidget");
    for (QObject *o : list) {
        auto *w = qobject_cast<QQuickWidget *>(o);
        if (!w || !w->rootObject()) {
            continue;
        }
        if (w->isVisible()) {
            return w;
        }
        if (!fallback) {
            fallback = w;
        }
    }
    return fallback;
}

static QQuickWidget *activeTimelineWidget()
{
    QQuickWidget *w = findTimelineWidget();
    if (!w) {
        fail(QStringLiteral("no_timeline"), QStringLiteral("No timeline is open in Kdenlive."));
    }
    return w;
}

static QVariant qmlValue(QQuickWidget *w, const QString &expression)
{
    QQmlContext *ctx = QQmlEngine::contextForObject(w->rootObject());
    if (!ctx) {
        ctx = w->rootContext();
    }
    QQmlExpression e(ctx, w->rootObject(), expression);
    bool undefined = false;
    const QVariant v = e.evaluate(&undefined);
    return (undefined || e.hasError()) ? QVariant() : v;
}

static QObject *qmlObject(QQuickWidget *w, const QString &expression)
{
    return qmlValue(w, expression).value<QObject *>();
}

static QObject *monitorManager()
{
    // The manager is not a child of the window, but it owns the monitor actions.
    const auto actions = requireMainWindow()->findChildren<QAction *>();
    for (QAction *a : actions) {
        if (a->parent() && isA(a->parent(), "MonitorManager")) {
            return a->parent();
        }
    }
    // Actions owned by the manager are reachable through the widgets they were added to.
    const auto widgets = requireMainWindow()->findChildren<QWidget *>();
    for (QWidget *w : widgets) {
        const auto wa = w->actions();
        for (QAction *a : wa) {
            if (a->parent() && isA(a->parent(), "MonitorManager")) {
                return a->parent();
            }
        }
    }
    const auto mw = requireMainWindow()->actions();
    for (QAction *a : mw) {
        if (a->parent() && isA(a->parent(), "MonitorManager")) {
            return a->parent();
        }
    }
    return nullptr;
}

static QObject *coreObject()
{
    QObject *mm = monitorManager();
    return mm ? mm->parent() : nullptr;
}

static QObject *monitorWidget(const char *dockName)
{
    const auto list = descendants(requireMainWindow(), "Monitor");
    for (QObject *o : list) {
        for (QObject *p = o; p; p = p->parent()) {
            if (p->objectName() == QLatin1String(dockName)) {
                return o;
            }
        }
    }
    return nullptr;
}

static QAbstractItemModel *binModel() { return clipList(requireMainWindow()); }

// Refuses for a moment if saving would freeze Kdenlive; whoever asked tries again.
static void mustBeAbleToSave()
{
    const QString clip = clipBeingRead(binModel());
    if (!clip.isEmpty()) {
        fail(QStringLiteral("loading"), QStringLiteral("Kdenlive is still reading \"%1\" into the project bin. Try again in a moment.").arg(clip));
    }
}

static QObject *effectStackModel()
{
    const auto stacks = descendants(requireMainWindow(), "EffectStackView");
    for (QObject *s : stacks) {
        const auto views = s->findChildren<QTreeView *>();
        for (QTreeView *v : views) {
            QAbstractItemModel *m = v->model();
            while (auto *proxy = qobject_cast<QAbstractProxyModel *>(m)) {
                m = proxy->sourceModel();
            }
            if (m && isA(m, "EffectStackModel")) {
                return m;
            }
        }
    }
    return nullptr;
}

// Kdenlive's own program file. Linux AppImages start it through a link with another name.
static QString program()
{
    return QFileInfo(QCoreApplication::applicationFilePath()).canonicalFilePath();
}

static QUndoStack *undoStack()
{
    // Kdenlive's undo group has no parent, but its Undo History panel points to it.
    const auto widgets = QApplication::allWidgets();
    for (QWidget *w : widgets) {
        auto *view = qobject_cast<QUndoView *>(w);
        if (view && view->group() && view->group()->activeStack()) {
            return view->group()->activeStack();
        }
    }
    return nullptr;
}

static QObject *resolve(const QString &name)
{
    QObject *o = nullptr;
    if (name == QLatin1String("timeline")) {
        o = qmlObject(activeTimelineWidget(), QStringLiteral("timeline"));
    } else if (name == QLatin1String("model")) {
        o = qmlObject(activeTimelineWidget(), QStringLiteral("controller"));
    } else if (name == QLatin1String("guides")) {
        o = qmlObject(activeTimelineWidget(), QStringLiteral("guidesModel"));
        while (auto *proxy = qobject_cast<QAbstractProxyModel *>(o)) {
            o = proxy->sourceModel();
        }
    } else if (name == QLatin1String("subtitles")) {
        o = qmlObject(activeTimelineWidget(), QStringLiteral("subtitleModel"));
    } else if (name == QLatin1String("mainwindow")) {
        o = requireMainWindow();
    } else if (name == QLatin1String("monitormanager")) {
        o = monitorManager();
    } else if (name == QLatin1String("core")) {
        o = coreObject();
    } else if (name == QLatin1String("projectmanager")) {
        if (QObject *core = coreObject()) {
            const auto l = descendants(core, "ProjectManager");
            o = l.isEmpty() ? nullptr : l.first();
        }
    } else if (name == QLatin1String("projectmonitor")) {
        o = monitorWidget("projectmonitor");
    } else if (name == QLatin1String("clipmonitor")) {
        o = monitorWidget("clipmonitor");
    } else if (name == QLatin1String("bin")) {
        const auto l = descendants(requireMainWindow(), "Bin");
        o = l.isEmpty() ? nullptr : l.first();
    } else if (name == QLatin1String("binmodel")) {
        o = binModel();
    } else if (name == QLatin1String("effectstack")) {
        o = effectStackModel();
    } else if (name.startsWith(QLatin1String("class:"))) {
        // class:Name or class:Name#index, among the window's and Core's children
        const QString spec = name.mid(6);
        const QByteArray cls = spec.section(QLatin1Char('#'), 0, 0).toLatin1();
        const int ix = spec.section(QLatin1Char('#'), 1, 1).toInt();
        auto l = descendants(requireMainWindow(), cls.constData());
        if (QObject *core = coreObject()) {
            l += descendants(core, cls.constData());
        }
        o = l.value(ix, nullptr);
    }
    if (!o) {
        fail(QStringLiteral("no_object"), QStringLiteral("Kdenlive object '%1' is not available right now.").arg(name));
    }
    return o;
}

// ---------------------------------------------------------------- calling methods

static QVariant invoke(QObject *obj, const QString &method, const QJsonArray &args)
{
    const QMetaObject *mo = obj->metaObject();
    // "name" or a full signature, "name(int,int)"
    const bool exact = method.contains(QLatin1Char('('));
    const QByteArray wanted = exact ? QMetaObject::normalizedSignature(method.toLatin1().constData()) : method.toLatin1();
    bool nameSeen = false;
    for (int i = mo->methodCount() - 1; i >= 0; --i) {
        const QMetaMethod m = mo->method(i);
        if (exact ? (m.methodSignature() != wanted) : (m.name() != wanted)) {
            continue;
        }
        if (m.methodType() == QMetaMethod::Constructor) {
            continue;
        }
        nameSeen = true;
        if (m.parameterCount() != args.size()) {
            continue;
        }
        std::vector<QVariant> store(size_t(args.size()));
        bool ok = true;
        for (int p = 0; p < args.size() && ok; ++p) {
            const QMetaType pt = m.parameterMetaType(p);
            ok = pt.isValid() && toArgument(args.at(p), pt, store[size_t(p)]);
        }
        if (!ok) {
            continue;
        }
        const QMetaType rt = m.returnMetaType();
        const bool isVoid = rt.id() == QMetaType::Void || !rt.isValid();
        if (!rt.isValid() && qstrcmp(m.typeName(), "void") != 0 && m.typeName()[0] != '\0') {
            fail(QStringLiteral("unsupported"), QStringLiteral("%1 returns %2, which cannot be read.").arg(method, QString::fromLatin1(m.typeName())));
        }
        QVariant ret;
        std::vector<void *> argv;
        if (isVoid) {
            argv.push_back(nullptr);
        } else if (rt.id() == QMetaType::QVariant) {
            argv.push_back(&ret);
        } else {
            ret = QVariant(rt);
            argv.push_back(ret.data());
        }
        for (int p = 0; p < args.size(); ++p) {
            QVariant &v = store[size_t(p)];
            argv.push_back(m.parameterMetaType(p).id() == QMetaType::QVariant ? static_cast<void *>(&v) : v.data());
        }
        QMetaObject::metacall(obj, QMetaObject::InvokeMetaMethod, i, argv.data());
        return ret;
    }
    fail(QStringLiteral("no_method"), nameSeen ? QStringLiteral("%1 exists, but not with these %2 argument(s).").arg(method).arg(args.size())
                                               : QStringLiteral("This Kdenlive version has no method %1.").arg(method));
}

// ---------------------------------------------------------------- reading models

static QJsonArray dumpModel(const QAbstractItemModel *m, const QModelIndex &parent, const QHash<QString, int> &roles, int depth)
{
    QJsonArray rows;
    const int n = m->rowCount(parent);
    for (int r = 0; r < n; ++r) {
        const QModelIndex ix = m->index(r, 0, parent);
        QJsonObject o;
        for (auto it = roles.cbegin(); it != roles.cend(); ++it) {
            const QVariant v = m->data(ix, it.value());
            if (v.isValid()) {
                o.insert(it.key(), toJson(v));
            }
        }
        if (depth > 0) {
            const QJsonArray kids = dumpModel(m, ix, roles, depth - 1);
            if (!kids.isEmpty()) {
                o.insert(QStringLiteral("children"), kids);
            }
        }
        rows.append(o);
    }
    return rows;
}

// ---------------------------------------------------------------- clipboard

static QMimeData *copyMime(const QMimeData *src)
{
    auto *copy = new QMimeData;
    if (!src) {
        return copy;
    }
    const QStringList formats = src->formats();
    for (const QString &f : formats) {
        copy->setData(f, src->data(f));
    }
    if (src->hasImage()) {
        copy->setImageData(src->imageData());
    }
    return copy;
}

// ---------------------------------------------------------------- windows and dialogs

// The property that holds what the user entered in a form field; null for anything else.
static const char *fieldProperty(QWidget *w)
{
    if (qobject_cast<QComboBox *>(w)) {
        return "currentText";
    }
    if (qobject_cast<QCheckBox *>(w) || qobject_cast<QRadioButton *>(w)) {
        return "checked";
    }
    if (qobject_cast<QSpinBox *>(w) || qobject_cast<QDoubleSpinBox *>(w)) {
        return "value";
    }
    return qobject_cast<QLineEdit *>(w) ? "text" : nullptr;
}

static QJsonObject describeDialog(QWidget *w)
{
    QJsonObject o{{QStringLiteral("title"), w->windowTitle()}, {QStringLiteral("class"), QString::fromLatin1(w->metaObject()->className())}};
    QJsonArray text;
    const auto labels = w->findChildren<QLabel *>();
    for (QLabel *l : labels) {
        if (l->isVisible() && !l->text().trimmed().isEmpty()) {
            text.append(l->text());
        }
    }
    QJsonArray buttons;
    const auto pbs = w->findChildren<QPushButton *>();
    for (QPushButton *b : pbs) {
        if (b->isVisible() && !b->text().isEmpty()) {
            QString t = b->text();
            buttons.append(t.remove(QLatin1Char('&')) + (b->isEnabled() ? QString() : QStringLiteral(" (off for now)")));
        }
    }
    // Lists, such as the files that are missing.
    QJsonArray rows;
    const auto views = w->findChildren<QAbstractItemView *>();
    for (QAbstractItemView *v : views) {
        if (!v->isVisible() || !v->model() || qobject_cast<QHeaderView *>(v)) {
            continue;
        }
        std::function<void(const QModelIndex &)> list = [&](const QModelIndex &under) {
            for (int r = 0; r < v->model()->rowCount(under) && rows.size() < 25; ++r) {
                QStringList cells;
                for (int c = 0; c < qMin(v->model()->columnCount(under), 8); ++c) {
                    cells << v->model()->index(r, c, under).data().toString().simplified();
                }
                cells.removeAll(QString());
                if (!cells.isEmpty()) {
                    rows.append(cells.join(QStringLiteral(" | ")));
                }
                list(v->model()->index(r, 0, under));
            }
        };
        list({});
    }
    QJsonArray fields;
    const auto children = w->findChildren<QWidget *>();
    for (QWidget *c : children) {
        const char *property = c->isVisible() && c->isEnabled() ? fieldProperty(c) : nullptr;
        if (!property || c->objectName().isEmpty() || c->objectName().startsWith(QLatin1String("qt_"))) {
            continue;
        }
        QJsonObject f{{QStringLiteral("name"), c->objectName()}, {QStringLiteral("value"), QJsonValue::fromVariant(c->property(property))}};
        if (auto *b = qobject_cast<QAbstractButton *>(c)) {
            f.insert(QStringLiteral("label"), b->text().remove(QLatin1Char('&')));
        }
        if (auto *combo = qobject_cast<QComboBox *>(c)) {
            QJsonArray options;
            for (int i = 0; i < qMin(combo->count(), 40); ++i) {
                options.append(combo->itemText(i));
            }
            f.insert(QStringLiteral("options"), options);
        }
        fields.append(f);
    }
    o.insert(QStringLiteral("text"), text);
    if (!rows.isEmpty()) {
        o.insert(QStringLiteral("rows"), rows);
    }
    o.insert(QStringLiteral("fields"), fields);
    o.insert(QStringLiteral("buttons"), buttons);
    return o;
}

/// Kdenlive's window with a progress bar, as while it opens a project. It asks nothing, but nothing else may happen meanwhile.
static bool atWork()
{
    return qobject_cast<QProgressDialog *>(QApplication::activeModalWidget());
}

static QJsonValue openDialog()
{
    QWidget *w = QApplication::activeModalWidget();
    if (!w || isA(w, "MainWindow") || atWork()) {
        return QJsonValue::Null;
    }
    return describeDialog(w);
}

// ---------------------------------------------------------------- name tags on the timeline

// Shows, over the timeline, what was just edited and by whom. It only paints: the
// mouse goes straight through it to Kdenlive.
class TagOverlay : public QWidget
{
public:
    explicit TagOverlay(QQuickWidget *timeline)
        : QWidget(timeline)
        , m_timeline(timeline)
    {
        setAttribute(Qt::WA_TransparentForMouseEvents);
        setAttribute(Qt::WA_NoSystemBackground);
        setFocusPolicy(Qt::NoFocus);
        m_tick.setInterval(60);
        QObject::connect(&m_tick, &QTimer::timeout, this, [this]() { advance(); });
    }

    void mark(const QString &who, const QString &what, const QJsonObject &where)
    {
        Tag t;
        t.who = who;
        t.what = what;
        t.color = colorFor(who);
        const QJsonArray clips = where.value(QStringLiteral("clips")).toArray();
        for (const QJsonValue &c : clips) {
            if (c.toInt(-1) > -1) {
                t.clips << c.toInt();
            }
        }
        t.track = where.value(QStringLiteral("track")).toInt(-1);
        t.from = where.value(QStringLiteral("from")).toInt(-1);
        t.to = where.value(QStringLiteral("to")).toInt(-1);
        if (t.clips.isEmpty() && t.from < 0) {
            return;
        }
        t.age.start();
        // One tag per agent: its newest edit replaces its older one.
        for (int i = m_tags.size() - 1; i >= 0; --i) {
            if (m_tags.at(i).who == who) {
                m_tags.removeAt(i);
            }
        }
        m_tags << t;
        setGeometry(m_timeline->rect());
        raise();
        show();
        m_tick.start();
        update();
    }

private:
    struct Tag
    {
        QString who;
        QString what;
        QColor color;
        QList<int> clips;
        int track{-1};
        int from{-1};
        int to{-1};
        QElapsedTimer age;
    };
    static constexpr int HOLD = 3200;
    static constexpr int FADE = 700;

    QQuickWidget *m_timeline;
    QList<Tag> m_tags;
    QTimer m_tick;

    static QColor colorFor(const QString &who)
    {
        if (who.compare(QLatin1String("Claude"), Qt::CaseInsensitive) == 0) {
            return QColor(0xD9, 0x77, 0x57);
        }
        static const QColor palette[] = {QColor(0x4C, 0xC3, 0x5A), QColor(0xF0, 0xA0, 0x30), QColor(0x9B, 0x6D, 0xF2),
                                         QColor(0x2F, 0xB8, 0xC4), QColor(0xE8, 0x5D, 0x9A), QColor(0x5B, 0x9B, 0xF5)};
        uint h = 0;
        for (const QChar c : who) {
            h = h * 31 + c.toLower().unicode();
        }
        return palette[h % 6];
    }

    void advance()
    {
        for (int i = m_tags.size() - 1; i >= 0; --i) {
            if (m_tags.at(i).age.elapsed() > HOLD + FADE) {
                m_tags.removeAt(i);
            }
        }
        if (m_tags.isEmpty()) {
            m_tick.stop();
            hide();
            return;
        }
        setGeometry(m_timeline->rect());
        update();
    }

    static void collect(QQuickItem *item, const char *property, const QList<int> &ids, QList<QQuickItem *> &found)
    {
        if (item->metaObject()->indexOfProperty(property) >= 0) {
            if (ids.contains(item->property(property).toInt())) {
                found << item;
                return;
            }
        }
        const auto kids = item->childItems();
        for (QQuickItem *k : kids) {
            collect(k, property, ids, found);
        }
    }

    QRectF area(const Tag &t) const
    {
        QQuickItem *root = m_timeline->rootObject();
        if (!root) {
            return {};
        }
        QRectF r;
        QList<QQuickItem *> items;
        if (!t.clips.isEmpty()) {
            collect(root, "clipId", t.clips, items);
            for (QQuickItem *i : std::as_const(items)) {
                r = r.united(i->mapRectToScene(QRectF(0, 0, i->width(), i->height())));
            }
        }
        if (r.isEmpty() && t.from >= 0 && t.track >= 0) {
            collect(root, "trackInternalId", {t.track}, items);
            const double scale = qmlValue(m_timeline, QStringLiteral("timeline.scaleFactor")).toDouble();
            if (!items.isEmpty() && scale > 0) {
                QQuickItem *i = items.first();
                r = i->mapRectToScene(QRectF(t.from * scale, 0, qMax(2.0, (qMax(t.to, t.from) - t.from) * scale), i->height()));
            }
        }
        return r;
    }

    void paintEvent(QPaintEvent *) override
    {
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        for (const Tag &t : std::as_const(m_tags)) {
            const QRectF target = area(t);
            if (target.isEmpty()) {
                continue;
            }
            const qint64 age = t.age.elapsed();
            p.setOpacity(age > HOLD ? qBound(0.0, 1.0 - double(age - HOLD) / FADE, 1.0) : 1.0);
            const QRectF seen = target.intersected(QRectF(rect()));
            if (!seen.isEmpty()) {
                QColor fill = t.color;
                fill.setAlpha(45);
                p.setPen(QPen(t.color, 2));
                p.setBrush(fill);
                p.drawRoundedRect(seen.adjusted(1, 1, -1, -1), 3, 3);
            }
            QFont bold = font();
            bold.setBold(true);
            const QFontMetrics fb(bold);
            const QFontMetrics fn(font());
            const QString what = fn.elidedText(t.what, Qt::ElideRight, 260);
            const double w = qMax(fb.horizontalAdvance(t.who), fn.horizontalAdvance(what)) + 16;
            const double h = fb.height() + (what.isEmpty() ? 0 : fn.height()) + 8;
            // Pointer tip near the end of the edited area, kept inside the timeline.
            QPointF tip(qBound(4.0, seen.isEmpty() ? target.center().x() : qMin(seen.right() - 6, seen.left() + 140), width() - 14.0),
                        qBound(4.0, target.center().y(), height() - 18.0));
            QPainterPath cursor;
            cursor.moveTo(tip);
            cursor.lineTo(tip + QPointF(0, 16));
            cursor.lineTo(tip + QPointF(4.2, 12.3));
            cursor.lineTo(tip + QPointF(11.3, 11.6));
            cursor.closeSubpath();
            p.setPen(QPen(Qt::white, 1.4));
            p.setBrush(t.color);
            p.drawPath(cursor);
            QRectF box(tip.x() + 13, tip.y() + 12, w, h);
            if (box.right() > width() - 4) {
                box.moveRight(tip.x() - 4);
            }
            if (box.bottom() > height() - 4) {
                box.moveBottom(tip.y() - 4);
            }
            p.setPen(QPen(t.color, 1.5));
            p.setBrush(QColor(18, 20, 24, 235));
            p.drawRoundedRect(box, 5, 5);
            p.setFont(bold);
            p.setPen(t.color.lighter(125));
            p.drawText(box.adjusted(8, 4, -8, 0), Qt::AlignLeft | Qt::AlignTop, t.who);
            if (!what.isEmpty()) {
                p.setFont(font());
                p.setPen(QColor(235, 235, 235));
                p.drawText(box.adjusted(8, 4 + fb.height(), -8, 0), Qt::AlignLeft | Qt::AlignTop, what);
            }
        }
    }
};

// First child of every transaction's macro, so it is undone last. QUndoStack skips undo() for a
// command that is already obsolete, but drops one that becomes obsolete while it is being
// undone: that is what makes a failed edit revert its edits and vanish from the history.
class RollbackMark : public QUndoCommand
{
public:
    QUndoCommand *drop{nullptr};
    void undo() override
    {
        if (drop) {
            drop->setObsolete(true);
        }
    }
};

// ---------------------------------------------------------------- the server

class Bridge : public QObject
{
public:
    Bridge()
    {
        // The first time as soon as Kdenlive handles events: that is at its welcome screen.
        m_poll.setInterval(0);
        QObject::connect(&m_poll, &QTimer::timeout, this, [this]() {
            m_poll.setInterval(300);
            if (!m_named) {
                listen();
            }
            watchStart();
            attach();
        });
        m_poll.start();
        // After its welcome screen is closed, 25.12 goes on building its main window and wants to end one
        // second later. That comes to nothing if it takes longer to build.
        m_leave.setInterval(400);
        QObject::connect(&m_leave, &QTimer::timeout, this, []() { QCoreApplication::exit(1); });
    }

    ~Bridge() override { removeAnnouncement(); }

private:
    struct Request
    {
        QPointer<QLocalSocket> socket;
        QJsonObject body;
    };

    QTimer m_poll;
    QTimer m_leave;
    QPointer<QWindow> m_start; // the welcome screen, once it is being watched
    QLocalServer m_server;
    QPointer<QToolButton> m_button;
    QPointer<TagOverlay> m_overlay;
    QString m_announcement;
    QList<Request> m_queue;
    QHash<QLocalSocket *, QByteArray> m_buffers;
    int m_depth{0};
    int m_clients{0};
    bool m_enabled{true};
    bool m_named{false};    // it has tried to open its pipe
    bool m_attached{false}; // the main window is there
    bool m_inside{false}; // running a request that belongs to the open transaction
    QTimer m_idle;

    // From the first moment on, so that whoever started Kdenlive learns what it is waiting for.
    void listen()
    {
        m_named = true;
        const QString name = QStringLiteral("kdenlive-claude-%1").arg(QCoreApplication::applicationPid());
        QLocalServer::removeServer(name);
        m_server.setSocketOptions(QLocalServer::UserAccessOption);
        if (!m_server.listen(name)) {
            qWarning("Claude bridge: cannot listen: %s", qPrintable(m_server.errorString()));
            return;
        }
        QObject::connect(&m_server, &QLocalServer::newConnection, this, [this]() { accept(); });
        QObject::connect(qApp, &QCoreApplication::aboutToQuit, this, [this]() { removeAnnouncement(); });
        announce();
    }

    void watchStart()
    {
        QWindow *w = m_start ? nullptr : start::screen();
        if (!w) {
            return;
        }
        m_start = w;
        if (start::offers(w, "closeApp()")) {
            QObject::connect(w, SIGNAL(closeApp()), &m_leave, SLOT(start()));
        }
        // Up to 26.04 Kdenlive only learns of the X inside that window. Closed any other way (Alt+F4, the
        // taskbar), it is gone and Kdenlive waits for a choice for ever, with no window at all.
        QObject::connect(w, &QWindow::visibleChanged, this, [this](bool there) {
            if (!there) {
                QTimer::singleShot(300, this, [this]() {
                    if (QThread::currentThread()->loopLevel() > 0 && !mainWindow() && !start::screen()) {
                        start::close(m_start);
                    }
                });
            }
        });
    }

    void attach()
    {
        QMainWindow *w = mainWindow();
        if (!w || !w->isVisible()) {
            return;
        }
        m_poll.stop();
        m_attached = true;
        addButton(w);
        updateButton();
    }

    void addButton(QMainWindow *w)
    {
        m_button = new QToolButton(w);
        m_button->setObjectName(QStringLiteral("claude_bridge_button"));
        m_button->setCheckable(true);
        m_button->setChecked(true);
        m_button->setAutoRaise(true);
        m_button->setFocusPolicy(Qt::NoFocus);
        QObject::connect(m_button, &QToolButton::toggled, this, [this](bool on) {
            m_enabled = on;
            updateButton();
        });
        // Next to Undo/Render in the main toolbar; the status bar if there is no toolbar.
        QToolBar *bar = nullptr;
        const auto bars = w->findChildren<QToolBar *>();
        for (QToolBar *b : bars) {
            if (b->objectName() == QLatin1String("mainToolBar") && b->isVisible()) {
                bar = b;
            }
        }
        if (bar) {
            bar->addSeparator();
            bar->addWidget(m_button);
        } else {
            w->statusBar()->insertPermanentWidget(0, m_button);
        }
        // Wide enough for its usual texts, so a full toolbar cannot squeeze it.
        m_button->setText(QStringLiteral("\u25CF Claude: connected"));
        m_button->setMinimumWidth(m_button->sizeHint().width());
        m_button->show();
        m_idle.setSingleShot(true);
        m_idle.setInterval(2500);
        QObject::connect(&m_idle, &QTimer::timeout, this, [this]() { updateButton(); });
    }

    void updateButton(const QString &busy = QString())
    {
        if (!m_button) {
            return;
        }
        if (!m_server.isListening()) {
            m_button->setText(QStringLiteral("Claude: error"));
            m_button->setToolTip(QStringLiteral("The Claude bridge could not start. Restart Kdenlive."));
        } else if (!m_enabled) {
            m_button->setText(QStringLiteral("\u25CB Claude: off"));
            m_button->setToolTip(QStringLiteral("Claude cannot see or change this project. Click to switch it on."));
        } else if (!busy.isEmpty()) {
            m_button->setText(QStringLiteral("\u25CF Claude: %1").arg(busy.left(60)));
            m_idle.start();
        } else {
            m_button->setText(m_clients > 0 ? QStringLiteral("\u25CF Claude: connected") : QStringLiteral("\u25CF Claude: ready"));
            m_button->setToolTip(QStringLiteral("Claude can see and edit this project. Click to switch it off."));
        }
    }

    void showTag(const QJsonObject &p, const QJsonObject &where)
    {
        if (where.isEmpty()) {
            return;
        }
        QQuickWidget *t = nullptr;
        try {
            t = activeTimelineWidget();
        } catch (const BridgeError &) {
            return;
        }
        if (!m_overlay || m_overlay->parentWidget() != t) {
            delete m_overlay;
            m_overlay = new TagOverlay(t);
        }
        m_overlay->mark(who(p), p.value(QStringLiteral("label")).toString(), where);
    }

    static QString who(const QJsonObject &p)
    {
        const QString agent = p.value(QStringLiteral("agent")).toString().trimmed().left(40);
        return agent.isEmpty() ? QStringLiteral("Claude") : agent;
    }

    void announce()
    {
        const QString dir = QDir::homePath() + QStringLiteral("/.kdenlive-claude/instances");
        QDir().mkpath(dir);
        m_announcement = QStringLiteral("%1/%2.json").arg(dir).arg(QCoreApplication::applicationPid());
        QFile f(m_announcement);
        if (f.open(QIODevice::WriteOnly)) {
            f.write(QJsonDocument(QJsonObject{{QStringLiteral("pid"), qint64(QCoreApplication::applicationPid())},
                                              {QStringLiteral("pipe"), m_server.fullServerName()},
                                              {QStringLiteral("bridge"), QLatin1String(BRIDGE_VERSION)},
                                              {QStringLiteral("kdenlive"), QCoreApplication::applicationVersion()},
                                              {QStringLiteral("exe"), program()}})
                        .toJson(QJsonDocument::Compact));
        }
    }

    void removeAnnouncement()
    {
        if (!m_announcement.isEmpty()) {
            QFile::remove(m_announcement);
            m_announcement.clear();
        }
    }

    void accept()
    {
        while (QLocalSocket *s = m_server.nextPendingConnection()) {
            ++m_clients;
            updateButton();
            QObject::connect(s, &QLocalSocket::readyRead, this, [this, s]() { read(s); });
            QObject::connect(s, &QLocalSocket::disconnected, this, [this, s]() {
                --m_clients;
                m_buffers.remove(s);
                s->deleteLater();
                updateButton();
            });
            read(s);
        }
    }

    void read(QLocalSocket *s)
    {
        QByteArray &buf = m_buffers[s];
        buf += s->readAll();
        qsizetype nl;
        while ((nl = buf.indexOf('\n')) >= 0) {
            const QByteArray line = buf.left(nl);
            buf.remove(0, nl + 1);
            if (line.trimmed().isEmpty()) {
                continue;
            }
            m_queue.append({s, QJsonDocument::fromJson(line).object()});
            // Run from the event loop, never from inside readyRead: Qt does not emit
            // readyRead recursively, and a dialog opened by a call must not deafen us.
            QTimer::singleShot(0, this, [this]() { next(); });
        }
    }

    void next()
    {
        if (m_queue.isEmpty()) {
            return;
        }
        // Reached from a dialog that a transaction opened, this is not part of it.
        const bool outer = std::exchange(m_inside, false);
        process(m_queue.takeFirst());
        m_inside = outer;
    }

    void process(const Request &rq)
    {
        const QString method = rq.body.value(QStringLiteral("method")).toString();
        const QJsonObject params = rq.body.value(QStringLiteral("params")).toObject();
        const QJsonValue id = rq.body.value(QStringLiteral("id"));
        QJsonObject reply{{QStringLiteral("id"), id}};
        ++m_depth;
        try {
            if (method == QLatin1String("transaction")) {
                if (m_inside) {
                    fail(QStringLiteral("busy"), QStringLiteral("An edit is already open."));
                }
                guard(method);
                transaction(rq.socket, id, params);
                --m_depth;
                return;
            }
            reply.insert(QStringLiteral("result"), handle(method, params));
            if (m_inside) {
                settleEffectPanel();
            }
        } catch (const BridgeError &e) {
            reply.insert(QStringLiteral("error"), QJsonObject{{QStringLiteral("code"), e.code}, {QStringLiteral("message"), e.message}});
        }
        --m_depth;
        send(rq.socket, reply);
    }

    static void send(const QPointer<QLocalSocket> &s, const QJsonObject &o)
    {
        if (s && s->state() == QLocalSocket::ConnectedState) {
            s->write(QJsonDocument(o).toJson(QJsonDocument::Compact) + '\n');
            s->flush();
        }
    }

    void guard(const QString &method)
    {
        static const QStringList always{QStringLiteral("ping"), QStringLiteral("dialog"), QStringLiteral("dialog_click"), QStringLiteral("dialog_set"),
                                        QStringLiteral("choose"), QStringLiteral("format_folders")};
        if (always.contains(method)) {
            return;
        }
        if (!m_attached) {
            fail(QStringLiteral("not_ready"), start::waiting(start::screen()) ? QStringLiteral("Kdenlive is waiting at its welcome screen. No project is open yet.")
                                                                              : QStringLiteral("Kdenlive is still starting."));
        }
        if (!m_enabled) {
            fail(QStringLiteral("switched_off"),
                 QStringLiteral("Claude is switched off in Kdenlive. Click the \"Claude: off\" button in the Kdenlive toolbar to switch it on."));
        }
        if (m_inside) {
            return;
        }
        if (m_depth > 1 && method != QLatin1String("screenshot")) {
            fail(QStringLiteral("busy"), QStringLiteral("Kdenlive is still working on the previous request, or is waiting for an answer in a dialog."));
        }
        if (method == QLatin1String("screenshot")) {
            return;
        }
        const QJsonValue d = openDialog();
        if (!d.isNull()) {
            fail(QStringLiteral("dialog_open"), QStringLiteral("A dialog is open in Kdenlive (\"%1\"). It has to be answered first.")
                                                    .arg(d.toObject().value(QStringLiteral("title")).toString()));
        }
        if (atWork()) {
            fail(QStringLiteral("loading"), QStringLiteral("Kdenlive is still opening a project."));
        }
        if (!undoStack()) {
            fail(QStringLiteral("not_ready"), QStringLiteral("Kdenlive is still starting, or has no project open."));
        }
        if (QApplication::mouseButtons() != Qt::NoButton) {
            fail(QStringLiteral("user_busy"), QStringLiteral("The user is dragging something in Kdenlive."));
        }
    }

    QJsonValue handle(const QString &method, const QJsonObject &p)
    {
        guard(method);
        if (method == QLatin1String("ping")) {
            QMainWindow *w = m_attached ? mainWindow() : nullptr;
            // Differs for every project and sequence, so a client notices when another one is in front.
            QQuickWidget *t = w ? findTimelineWidget() : nullptr; // none when a project could not be opened
            const auto timeline = quintptr(t ? qmlObject(t, QStringLiteral("controller")) : nullptr);
            return QJsonObject{{QStringLiteral("timeline"), QString::number(timeline, 16)},
                               {QStringLiteral("bridge"), QLatin1String(BRIDGE_VERSION)},
                               {QStringLiteral("protocol"), PROTOCOL},
                               {QStringLiteral("kdenlive"), QCoreApplication::applicationVersion()},
                               {QStringLiteral("qt"), QLatin1String(qVersion())},
                               {QStringLiteral("exe"), program()},
                               {QStringLiteral("pid"), qint64(QCoreApplication::applicationPid())},
                               {QStringLiteral("window"), w ? QJsonValue(w->windowTitle()) : QJsonValue::Null},
                               {QStringLiteral("modified"), w && w->isWindowModified()},
                               {QStringLiteral("start"), m_attached ? QJsonValue::Null : QJsonValue(start::describe())},
                               {QStringLiteral("ready"), t && undoStack() && !atWork()},
                               {QStringLiteral("enabled"), m_enabled},
                               {QStringLiteral("busy"), m_depth > 1 || atWork()},
                               {QStringLiteral("dialog"), openDialog()}};
        }
        if (method == QLatin1String("dialog")) {
            return openDialog();
        }
        if (method == QLatin1String("choose")) {
            return start::choose(p.value(QStringLiteral("file")).toString(), p.value(QStringLiteral("format")).toString());
        }
        if (method == QLatin1String("format_folders")) {
            // As Kdenlive looks for them itself: the names of its own formats are the paths of their files.
            const QStringList own = QStandardPaths::locateAll(QStandardPaths::AppDataLocation, QStringLiteral("profiles/"), QStandardPaths::LocateDirectory);
            return QJsonObject{{QStringLiteral("own"), QJsonArray::fromStringList(own)}};
        }
        if (method == QLatin1String("dialog_click")) {
            return clickDialog(p.value(QStringLiteral("button")).toString());
        }
        if (method == QLatin1String("dialog_set")) {
            return setDialogField(p.value(QStringLiteral("name")).toString(), p.value(QStringLiteral("value")));
        }
        if (method == QLatin1String("screenshot")) {
            return screenshot(p);
        }
        if (method == QLatin1String("describe")) {
            return describe(resolve(p.value(QStringLiteral("object")).toString()));
        }
        if (method == QLatin1String("model")) {
            return model(p);
        }
        if (method == QLatin1String("actions")) {
            return actions();
        }
        if (method == QLatin1String("undo_state")) {
            return undoState();
        }
        if (method == QLatin1String("snapshot")) {
            return snapshot(p.value(QStringLiteral("to")).toString(), p.value(QStringLiteral("keep")).toBool());
        }
        if (method == QLatin1String("here")) {
            return here();
        }
        if (method == QLatin1String("fonts")) {
            return fonts(p.value(QStringLiteral("name")).toString());
        }
        if (method == QLatin1String("clip_xml")) {
            return clipXml(p.value(QStringLiteral("clip")).toInt());
        }
        return step(method, p);
    }

    QJsonValue step(const QString &op, const QJsonObject &p)
    {
        if (op == QLatin1String("call")) {
            if (p.value(QStringLiteral("name")).toString().contains(QLatin1String("save"), Qt::CaseInsensitive)) {
                mustBeAbleToSave();
            }
            return toJson(invoke(resolve(p.value(QStringLiteral("object")).toString()), p.value(QStringLiteral("name")).toString(),
                                 p.value(QStringLiteral("args")).toArray()));
        }
        if (op == QLatin1String("get")) {
            QObject *o = resolve(p.value(QStringLiteral("object")).toString());
            const QByteArray n = p.value(QStringLiteral("name")).toString().toLatin1();
            if (o->metaObject()->indexOfProperty(n.constData()) < 0) {
                fail(QStringLiteral("no_property"), QStringLiteral("This Kdenlive version has no property %1.").arg(QString::fromLatin1(n)));
            }
            return toJson(o->property(n.constData()));
        }
        if (op == QLatin1String("action")) {
            const QString n = p.value(QStringLiteral("name")).toString();
            QAction *a = findAction(n);
            if (!a) {
                fail(QStringLiteral("no_action"), QStringLiteral("Kdenlive has no action '%1'.").arg(n));
            }
            if (!a->isEnabled()) {
                fail(QStringLiteral("action_disabled"), QStringLiteral("The action '%1' is disabled in Kdenlive right now.").arg(n));
            }
            if (n.contains(QLatin1String("save"))) {
                mustBeAbleToSave();
            }
            a->trigger();
            return true;
        }
        if (op == QLatin1String("effects")) {
            return setEffects(p.value(QStringLiteral("item")).toInt(-1), p.value(QStringLiteral("xml")).toString());
        }
        if (op == QLatin1String("undo") || op == QLatin1String("redo")) {
            QUndoStack *s = undoStack();
            if (!s || !(op == QLatin1String("undo") ? s->canUndo() : s->canRedo())) {
                fail(QStringLiteral("nothing"), QStringLiteral("There is nothing to %1.").arg(op));
            }
            const QString text = op == QLatin1String("undo") ? s->undoText() : s->redoText();
            op == QLatin1String("undo") ? s->undo() : s->redo();
            return text;
        }
        fail(QStringLiteral("no_method"), QStringLiteral("Unknown request '%1'.").arg(op));
    }

    // Hold Kdenlive still while one client reads, edits and checks, then keep the result as
    // a single undo step or put everything back. The event loop does not run meanwhile, so
    // the user's own clicks wait their turn instead of landing in the middle of the edit.
    void transaction(const QPointer<QLocalSocket> &socket, const QJsonValue &id, const QJsonObject &p)
    {
        const QPointer<QUndoStack> stack = undoStack();
        const QString label = p.value(QStringLiteral("label")).toString().left(120);
        updateButton(label);
        stack->beginMacro(who(p) == QLatin1String("Claude") ? QStringLiteral("Claude: ") + label : QStringLiteral("Claude (%1): %2").arg(who(p), label));
        auto *mark = new RollbackMark;
        stack->push(mark);
        send(socket, {{QStringLiteral("id"), id}, {QStringLiteral("result"), true}});
        bool keep = false;
        QJsonObject last;
        QJsonObject where;
        while (socket && socket->state() == QLocalSocket::ConnectedState) {
            qsizetype mine = -1;
            for (qsizetype i = 0; i < m_queue.size() && mine < 0; ++i) {
                mine = m_queue.at(i).socket == socket ? i : -1;
            }
            if (mine < 0) {
                if (socket->bytesAvailable() > 0) {
                    read(socket);
                } else if (!socket->waitForReadyRead(TRANSACTION_IDLE_MS)) {
                    break;
                }
                continue;
            }
            const Request rq = m_queue.takeAt(mine);
            const QString method = rq.body.value(QStringLiteral("method")).toString();
            if (method == QLatin1String("commit") || method == QLatin1String("rollback")) {
                keep = method == QLatin1String("commit");
                where = rq.body.value(QStringLiteral("params")).toObject().value(QStringLiteral("where")).toObject();
                last = {{QStringLiteral("id"), rq.body.value(QStringLiteral("id"))}, {QStringLiteral("result"), true}};
                break;
            }
            m_inside = true;
            process(rq);
            m_inside = false;
        }
        if (stack) {
            closeMacro(stack, mark, !keep);
        }
        if (keep) {
            showTag(p, where);
        }
        if (!last.isEmpty()) {
            send(socket, last);
        }
    }

    static void closeMacro(QUndoStack *stack, RollbackMark *mark, bool rollBack)
    {
        stack->endMacro();
        const int top = stack->index() - 1;
        if (top < 0) {
            return;
        }
        auto *macro = const_cast<QUndoCommand *>(stack->command(top));
        // Holds nothing but the mark: the edit changed nothing, so leave no entry behind.
        if (rollBack || macro->childCount() == 1) {
            mark->drop = macro;
            stack->undo();
            settleEffectPanel();
        }
    }

    /// The fonts of this computer that begin with the same word: {family: [[style, weight, slanted], …]}.
    static QJsonObject fonts(const QString &name)
    {
        QJsonObject found;
        const QStringList families = QFontDatabase::families();
        for (const QString &family : families) {
            if (!family.startsWith(name.section(QLatin1Char(' '), 0, 0, QString::SectionSkipEmpty), Qt::CaseInsensitive)) {
                continue;
            }
            QJsonArray styles;
            const QStringList names = QFontDatabase::styles(family);
            for (const QString &style : names) {
                styles.append(QJsonArray{style, QFontDatabase::weight(family, style), QFontDatabase::italic(family, style)});
            }
            found.insert(family, styles);
        }
        return found;
    }

    // Replace a clip's effects by those in a <kdenlive-scene>, leaving the clips it is
    // grouped with alone and handing the user's selection and clipboard back.
    static QJsonValue setEffects(int clip, const QString &xml)
    {
        QObject *timeline = resolve(QStringLiteral("timeline"));
        QObject *tm = resolve(QStringLiteral("model"));
        if (!invoke(tm, QStringLiteral("isClip"), {clip}).toBool()) {
            fail(QStringLiteral("no_clip"), QStringLiteral("There is no clip with id %1 in the timeline.").arg(clip));
        }
        const QJsonArray before = toJson(timeline->property("selection")).toArray();
        std::unique_ptr<QMimeData> saved(copyMime(QApplication::clipboard()->mimeData()));
        invoke(tm, QStringLiteral("requestAddToSelection"), {clip, true, true});
        invoke(timeline, QStringLiteral("deleteEffects"), {-1});
        if (!xml.isEmpty()) {
            QApplication::clipboard()->setText(xml);
            invoke(timeline, QStringLiteral("pasteEffects"), {-1});
            QApplication::clipboard()->setMimeData(saved.release());
        }
        restoreSelection(timeline, tm, before);
        return true;
    }

    QAction *findAction(const QString &name)
    {
        QMainWindow *w = requireMainWindow();
        if (QAction *a = w->findChild<QAction *>(name)) {
            return a;
        }
        const auto widgets = w->findChildren<QWidget *>();
        for (QWidget *x : widgets) {
            const auto l = x->actions();
            for (QAction *a : l) {
                if (a->objectName() == name) {
                    return a;
                }
            }
        }
        if (QObject *core = coreObject()) {
            return core->findChild<QAction *>(name);
        }
        return nullptr;
    }

    QJsonValue actions()
    {
        QHash<QString, QAction *> all;
        const auto collect = [&all](QAction *a) {
            if (!a->objectName().isEmpty()) {
                all.insert(a->objectName(), a);
            }
        };
        QMainWindow *w = requireMainWindow();
        const auto own = w->findChildren<QAction *>();
        for (QAction *a : own) {
            collect(a);
        }
        if (QObject *core = coreObject()) {
            const auto more = core->findChildren<QAction *>();
            for (QAction *a : more) {
                collect(a);
            }
        }
        QStringList names = all.keys();
        names.sort();
        QJsonArray out;
        for (const QString &n : std::as_const(names)) {
            QAction *a = all.value(n);
            QJsonObject o{{QStringLiteral("name"), n}, {QStringLiteral("text"), a->text().remove(QLatin1Char('&'))}, {QStringLiteral("enabled"), a->isEnabled()}};
            if (a->isCheckable()) {
                o.insert(QStringLiteral("checked"), a->isChecked());
            }
            out.append(o);
        }
        return out;
    }

    // What the user points at: the playhead, the selected clips, the in/out zone.
    static QJsonValue here()
    {
        QObject *timeline = resolve(QStringLiteral("timeline"));
        const auto l = descendants(resolve(QStringLiteral("projectmonitor")), "MonitorProxy");
        return QJsonObject{{QStringLiteral("playhead"), l.isEmpty() ? QJsonValue() : toJson(l.first()->property("position"))},
                           {QStringLiteral("selection"), toJson(timeline->property("selection"))},
                           {QStringLiteral("zone"), QJsonArray{toJson(timeline->property("zoneIn")), toJson(timeline->property("zoneOut"))}}};
    }

    // Writes the project as it is on screen to a temporary folder and returns the file's path. "Save a copy"
    // is Kdenlive's only way to do this, and it is meant for people: it pauses playback, moves the
    // folder the next Open dialog starts in and drops a pending autosave. All of that is kept from
    // the user here. (KDE leaves files in the temporary folder out of the recent files list.)
    // Subtitles are written next to the project, so each copy has a folder of its own. With "to" the
    // copy also goes there; "keep" is for copies another program reads for a while, such as a render.
    static QJsonValue snapshot(const QString &to, bool keep)
    {
        mustBeAbleToSave();
        QObject *manager = resolve(QStringLiteral("projectmanager"));
        const QDir root(QDir(QDir::tempPath()).filePath(QStringLiteral("kdenlive-claude")));
        const auto old = root.entryInfoList(QDir::Dirs | QDir::NoDotAndDotDot);
        for (const QFileInfo &f : old) {
            const qint64 age = f.lastModified().secsTo(QDateTime::currentDateTime());
            if (age > (f.fileName().startsWith(QLatin1String("keep")) ? 48 * 3600 : 60)) {
                QDir(f.absoluteFilePath()).removeRecursively();
            }
        }
        const QString folder = root.filePath((keep ? QStringLiteral("keep-") : QStringLiteral("live-")) + QUuid::createUuid().toString(QUuid::WithoutBraces));
        if (!QDir().mkpath(folder)) {
            fail(QStringLiteral("no_snapshot"), QStringLiteral("Could not create the temporary folder %1.").arg(folder));
        }
        const QString path = QDir(folder).filePath(to.isEmpty() ? QStringLiteral("project.kdenlive") : QFileInfo(to).fileName());

        // A monitor only pauses if its button says it is playing.
        QList<QObject *> playing;
        for (const QString &name : {QStringLiteral("projectmonitor"), QStringLiteral("clipmonitor")}) {
            QObject *monitor = monitorWidget(name.toLatin1().constData());
            const auto buttons = monitor ? descendants(monitor, "KDualAction") : QList<QObject *>();
            for (QObject *b : buttons) {
                auto *a = qobject_cast<QAction *>(b);
                if (a && a->icon().name() == QLatin1String("media-playback-pause")) {
                    playing.append(monitor);
                    break;
                }
            }
        }
        const auto say = [&playing](bool on) {
            for (QObject *monitor : std::as_const(playing)) {
                QMetaObject::invokeMethod(monitor, "updatePlayAction", Qt::DirectConnection, Q_ARG(bool, on));
            }
        };

        using List = QStringList (*)(const QString &);
        using Add = void (*)(const QString &, const QString &);
#ifdef Q_OS_WIN
        QLibrary kio(QStringLiteral("libKF6KIOCore"));
#else
        QLibrary kio(QStringLiteral("KF6KIOCore"), 6);
#endif
        const auto folders = reinterpret_cast<List>(kio.resolve("_ZN11KRecentDirs4listERK7QString"));
        const auto addFolder = reinterpret_cast<Add>(kio.resolve("_ZN11KRecentDirs3addERK7QStringS2_"));
        const QString key = QStringLiteral(":KdenliveProjectsFolder");
        const QStringList used = folders && addFolder ? folders(key) : QStringList();

        say(false);
        bool ok = false;
        try {
            ok = invoke(manager, QStringLiteral("saveFileAs"), QJsonArray{path, true, true}).toBool();
        } catch (...) {
            say(true);
            throw;
        }
        say(true);
        for (auto it = used.crbegin(); it != used.crend(); ++it) {
            addFolder(key, *it);
        }
        if (requireMainWindow()->isWindowModified()) {
            QMetaObject::invokeMethod(manager, "slotStartAutoSave", Qt::DirectConnection);
        }
        if (!ok || !QFile::exists(path)) {
            fail(QStringLiteral("no_snapshot"), QStringLiteral("Kdenlive could not write a copy of the project."));
        }
        if (to.isEmpty()) {
            return path;
        }
        const QDir target = QFileInfo(to).dir();
        const auto written = QDir(folder).entryInfoList(QDir::Files);
        for (const QFileInfo &f : written) {
            const QString copy = target.filePath(f.fileName());
            if (!QFile::copy(f.absoluteFilePath(), copy)) {
                fail(QStringLiteral("no_snapshot"), QStringLiteral("Could not write %1.").arg(copy));
            }
        }
        return to;
    }

    static QJsonValue undoState()
    {
        QUndoStack *s = undoStack();
        if (!s) {
            fail(QStringLiteral("no_project"), QStringLiteral("No project is open in Kdenlive."));
        }
        QJsonArray recent;
        for (int i = s->index() - 1; i >= 0 && recent.size() < 100; --i) {
            recent.append(s->text(i));
        }
        return QJsonObject{{QStringLiteral("index"), s->index()},
                           {QStringLiteral("count"), s->count()},
                           {QStringLiteral("clean"), s->isClean()},
                           {QStringLiteral("next_undo"), s->canUndo() ? QJsonValue(s->undoText()) : QJsonValue::Null},
                           {QStringLiteral("next_redo"), s->canRedo() ? QJsonValue(s->redoText()) : QJsonValue::Null},
                           {QStringLiteral("recent"), recent}};
    }

    // A clip with its full effect stack, as Kdenlive's own Copy writes it.
    QJsonValue clipXml(int clip)
    {
        QObject *timeline = resolve(QStringLiteral("timeline"));
        QObject *tm = resolve(QStringLiteral("model"));
        if (!invoke(tm, QStringLiteral("isClip"), {clip}).toBool()) {
            fail(QStringLiteral("no_clip"), QStringLiteral("There is no clip with id %1 in the timeline.").arg(clip));
        }
        const QJsonArray before = toJson(timeline->property("selection")).toArray();
        std::unique_ptr<QMimeData> saved(copyMime(QApplication::clipboard()->mimeData()));
        invoke(tm, QStringLiteral("requestAddToSelection"), {clip, true, true});
        invoke(timeline, QStringLiteral("copyItem"), {});
        const QString xml = QApplication::clipboard()->text();
        QApplication::clipboard()->setMimeData(saved.release());
        restoreSelection(timeline, tm, before);
        return xml;
    }

    // Kdenlive's effect panel queues a reload whenever an effect comes or goes, and that
    // reload crashes if the clip has been deselected by the time it runs. A person cannot be
    // that quick; we can. So deliver what is queued for the panel before going on.
    static void settleEffectPanel()
    {
        const auto widgets = QApplication::allWidgets();
        for (QWidget *w : widgets) {
            const QByteArray c = w->metaObject()->className();
            if (c == "EffectStackView" || c == "MixStackView" || c == "TransitionStackView") {
                QCoreApplication::sendPostedEvents(w, QEvent::MetaCall);
            }
        }
    }

    static void restoreSelection(QObject *timeline, QObject *tm, const QJsonArray &ids)
    {
        settleEffectPanel();
        invoke(tm, QStringLiteral("requestClearSelection"), {});
        if (!ids.isEmpty()) {
            // One argument, the list: {ids} alone would copy the array instead of nesting it.
            invoke(timeline, QStringLiteral("selectItems(QList<int>)"), QJsonArray{QJsonValue(ids)});
        }
    }

    static QJsonValue describe(QObject *o)
    {
        const QMetaObject *mo = o->metaObject();
        QJsonArray methods;
        QJsonArray props;
        for (int i = QObject::staticMetaObject.methodCount(); i < mo->methodCount(); ++i) {
            const QMetaMethod m = mo->method(i);
            if (m.methodType() == QMetaMethod::Signal) {
                continue;
            }
            methods.append(QStringLiteral("%1 %2").arg(QString::fromLatin1(m.typeName()), QString::fromLatin1(m.methodSignature())));
        }
        for (int i = 0; i < mo->propertyCount(); ++i) {
            props.append(QString::fromLatin1(mo->property(i).name()));
        }
        return QJsonObject{{QStringLiteral("class"), QString::fromLatin1(mo->className())}, {QStringLiteral("methods"), methods}, {QStringLiteral("properties"), props}};
    }

    static QJsonValue model(const QJsonObject &p)
    {
        auto *m = qobject_cast<QAbstractItemModel *>(resolve(p.value(QStringLiteral("object")).toString()));
        if (!m) {
            fail(QStringLiteral("not_a_model"), QStringLiteral("That object is not a list."));
        }
        QHash<QString, int> roles;
        const QHash<int, QByteArray> named = m->roleNames();
        const QJsonArray wanted = p.value(QStringLiteral("roles")).toArray();
        for (const QJsonValue &v : wanted) {
            const int r = named.key(v.toString().toLatin1(), -1);
            if (r >= 0) {
                roles.insert(v.toString(), r);
            }
        }
        const QJsonObject numbered = p.value(QStringLiteral("numbered")).toObject();
        for (auto it = numbered.begin(); it != numbered.end(); ++it) {
            roles.insert(it.key(), it.value().toInt());
        }
        return dumpModel(m, QModelIndex(), roles, p.value(QStringLiteral("depth")).toInt(0));
    }

    static QWidget *requireDialog()
    {
        QWidget *w = QApplication::activeModalWidget();
        if (!w) {
            fail(QStringLiteral("no_dialog"), QStringLiteral("No dialog is open in Kdenlive."));
        }
        return w;
    }

    // Press a button by its text, or "@ok" for the accepting one whatever the language.
    static QJsonValue clickDialog(const QString &button)
    {
        QWidget *w = requireDialog();
        const auto pbs = w->findChildren<QPushButton *>();
        for (QPushButton *b : pbs) {
            QString t = b->text();
            t.remove(QLatin1Char('&'));
            auto *box = qobject_cast<QDialogButtonBox *>(b->parentWidget());
            const bool hit = button == QLatin1String("@ok") ? box && box->buttonRole(b) == QDialogButtonBox::AcceptRole
                                                            : t.compare(button, Qt::CaseInsensitive) == 0;
            if (hit && b->isVisible()) {
                if (!b->isEnabled()) {
                    fail(QStringLiteral("button_off"), QStringLiteral("'%1' cannot be pressed yet; something else in the dialog has to be settled first.").arg(t));
                }
                QTimer::singleShot(0, b, [b]() { b->click(); });
                return true;
            }
        }
        fail(QStringLiteral("no_button"), QStringLiteral("The dialog has no button '%1'.").arg(button));
    }

    static QJsonValue setDialogField(const QString &name, const QJsonValue &value)
    {
        QWidget *w = requireDialog();
        const auto fields = w->findChildren<QWidget *>(name);
        for (QWidget *f : fields) {
            const char *property = fieldProperty(f);
            if (!property) {
                continue;
            }
            if (auto *combo = qobject_cast<QComboBox *>(f)) {
                const int i = value.isDouble() ? value.toInt() : combo->findText(value.toString());
                if (i < 0 || i >= combo->count()) {
                    fail(QStringLiteral("no_option"), QStringLiteral("'%1' is not one of the choices.").arg(value.toVariant().toString()));
                }
                combo->setCurrentIndex(i);
            } else if (!f->setProperty(property, value.toVariant())) {
                fail(QStringLiteral("bad_value"), QStringLiteral("The field '%1' does not take that value.").arg(name));
            }
            return QJsonValue::fromVariant(f->property(property));
        }
        fail(QStringLiteral("no_field"), QStringLiteral("The dialog has no field '%1'.").arg(name));
    }

    static QJsonObject imageReply(QImage img, const QJsonObject &p)
    {
        const int maxWidth = p.value(QStringLiteral("max_width")).toInt(1280);
        const QSize full = img.size();
        if (img.width() > maxWidth) {
            img = img.scaledToWidth(maxWidth, Qt::SmoothTransformation);
        }
        QByteArray bytes;
        QBuffer buf(&bytes);
        buf.open(QIODevice::WriteOnly);
        img.convertToFormat(QImage::Format_RGB32).save(&buf, "PNG");
        return QJsonObject{{QStringLiteral("png"), QString::fromLatin1(bytes.toBase64())},
                           {QStringLiteral("width"), img.width()},
                           {QStringLiteral("height"), img.height()},
                           {QStringLiteral("full_width"), full.width()},
                           {QStringLiteral("full_height"), full.height()}};
    }

    static QJsonValue screenshot(const QJsonObject &p)
    {
        QWidget *w = requireMainWindow();
        const QString what = p.value(QStringLiteral("what")).toString();
        if (what == QLatin1String("timeline")) {
            w = activeTimelineWidget();
        } else if (what == QLatin1String("dialog") && QApplication::activeModalWidget()) {
            w = QApplication::activeModalWidget();
        }
        return imageReply(w->grab().toImage(), p);
    }
};

class BridgePlugin : public QGenericPlugin
{
    Q_OBJECT
    Q_PLUGIN_METADATA(IID QGenericPluginFactoryInterface_iid FILE "bridge.json")
public:
    QObject *create(const QString &key, const QString &) override
    {
        // The variables are inherited by Kdenlive's helpers (renderer, Glaxnimate, ...): stay out of those.
        const QString exe = QFileInfo(program()).completeBaseName().toLower();
        if (key.compare(QLatin1String("claudebridge"), Qt::CaseInsensitive) != 0 || exe != QLatin1String("kdenlive")) {
            return nullptr;
        }
        return new Bridge;
    }
};

#include "bridge.moc"
