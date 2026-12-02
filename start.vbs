Option Explicit
Dim shell, files, root, command, candidate, argument, started
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(WScript.ScriptFullName)
shell.CurrentDirectory = root
started = False
For Each candidate In Array("pythonw.exe", "pyw.exe -3")
  command = candidate & " " & Quote(root & "\desktop.pyw")
  For Each argument In WScript.Arguments
    command = command & " " & Quote(argument)
  Next
  On Error Resume Next
  Err.Clear
  shell.Run command, 0, False
  If Err.Number = 0 Then started = True
  On Error GoTo 0
  If started Then Exit For
Next
If Not started Then
  MsgBox "Python 3.9+ is required. Please install Python and try again.", 16, "Daily10"
End If

Function Quote(value)
  Quote = Chr(34) & Replace(value, Chr(34), Chr(34) & Chr(34)) & Chr(34)
End Function
