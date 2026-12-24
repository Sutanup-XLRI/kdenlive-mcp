// SPDX-License-Identifier: GPL-3.0-or-later
//
// Kdenlive before its main window is there: the welcome screen, or the notice it shows after a crash
// or an update. Both are QML windows without a class of their own, so they are known by their signals.
#pragma once

#include <QDir>
#include <QFile>
#include <QGuiApplication>
#include <QJSValue>
#include <QJsonArray>
#include <QJsonObject>
#include <QMetaObject>
#include <QStringList>
#include <QThread>
#include <QVariant>
#include <QWindow>

#include <cstdlib>

namespace start
{
inline bool offers(const QWindow *w, const char *signal)
{
    return w->metaObject()->indexOfSignal(signal) >= 0;
}

inline QWindow *screen()
{
    const auto windows = QGuiApplication::topLevelWindows();
    for (QWindow *w : windows) {
        if (w->isVisible() && offers(w, "openBlank()")) {
            return w;
        }
    }
    return nullptr;
}

/// Is it waiting for a choice? Then Kdenlive runs an event loop for it; while it builds its main window it runs none.
inline bool waiting(const QWindow *w)
{
    return w && QThread::currentThread()->loopLevel() > 0;
}

inline QStringList list(const QWindow *w, const char *property)
{
    QVariant v = w->property(property);
    if (v.canConvert<QJSValue>()) {
        v = v.value<QJSValue>().toVariant();
    }
    return v.toStringList();
}

/// What the user sees there. Only of use while there is no main window.
inline QJsonObject describe()
{
    const QWindow *w = screen();
    if (!waiting(w)) {
        return {{QStringLiteral("waiting"), false}};
    }
    QJsonArray recent;
    const QStringList files = list(w, "urls");
    for (const QString &f : files) {
        if (QFile::exists(f)) {
            recent.append(QDir::toNativeSeparators(f));
        }
    }
    return {{QStringLiteral("waiting"), true},
            {QStringLiteral("welcome"), offers(w, "openFile(QString)")},
            {QStringLiteral("crashed"), w->property("crashRecovery").toBool()},
            {QStringLiteral("upgraded"), w->property("wasUpgraded").toBool()},
            {QStringLiteral("first"), w->property("firstRun").toBool()},
            {QStringLiteral("recent"), recent}};
}

/// Do what a click there does: open a project, start one in a format of Kdenlive's list, or just go on.
inline bool choose(const QString &file, const QString &format)
{
    QWindow *w = screen();
    if (!waiting(w)) {
        return false;
    }
    if (file.isEmpty() && format.isEmpty()) {
        return QMetaObject::invokeMethod(w, "openBlank");
    }
    if (!offers(w, file.isEmpty() ? "openTemplate(QString)" : "openFile(QString)")) {
        return false;
    }
    if (file.isEmpty()) {
        return QMetaObject::invokeMethod(w, "openTemplate", Q_ARG(QString, format));
    }
    QMetaObject::invokeMethod(w, "fade");
    return QMetaObject::invokeMethod(w, "openFile", Q_ARG(QString, QDir::fromNativeSeparators(file)));
}

/// End Kdenlive after that window has been closed. No project has been opened yet, so nothing can be lost.
inline void close(QWindow *w)
{
    if (!w || !offers(w, "closeApp()")) {
        std::_Exit(1); // the notice after a crash has no such choice; what it is about stays as it is
    }
    QMetaObject::invokeMethod(w, "closeApp");
}
} // namespace start
