/** Why a call links to nothing. "Unread" is an include that resolves to no file read. */
export type Reason =
    // The call's file, name and place.
    | "notCCall"
    | "libraryName"
    | "macroName"
    | "spliced"
    | "inError"
    | "outsideFunction" // outside a function the parser read whole
    | "declaredInFunction"
    // Its file's build and conditionals.
    | "buildUnread"
    | "buildCxx"
    | "buildOpen" // its build may define any macro
    | "unbalanced" // the file's conditionals don't balance
    | "guardDefined" // the file's include guard is defined by its build
    | "deadBranch"
    // What its function holds before or around it.
    | "includeBefore" // an include in the function before the call
    | "inUnknownCall" // in the arguments of a name the reads don't declare
    | "afterUnknown" // after a name the reads don't declare, which may declare it
    | "afterMacro" // after a macro that may declare the name
    | "inMacroUse"
    | "inMacroArguments"
    | "inMacroDeclarator" // in a macro's argument it writes as a declarator
    // The declarations of its unit.
    | "declarationInDoubt"
    | "notFunction"
    | "weakOrAlias" // weak, an alias or `(f)`
    | "definedTwice"
    | "noUnit"
    // A definition in its unit: its own file's, or an included header's.
    | "inlineDefinition" // or one a macro may make inline
    | "unreadBetween"
    | "systemMacroBetween" // a system header that may make the name a macro
    | "otherBranch"
    | "includedAfter"
    | "skippableHeader" // a header whose include guard what the reads can't see may define
    | "headerBranch"
    | "includedInBranch"
    | "headerWithOthers" // a header's external definition, with others
    // An external definition in another C file.
    | "systemMacro" // a name a system header may make a macro
    | "undeclaredBefore"
    | "staticUndefined" // static, or a macro may make it, with no definition in its unit
    | "unreadBefore"
    | "linkageUnknown" // or a definition the reads may not show
    | "noDefinition"
    | "severalDefinitions"
    | "definedInHeader"
    | "definitionBuildUnread"
    | "definitionBuildOpen" // or its build compiles it as C++
    | "builtOnSome" // a build file compiles the definition's file in some builds only
    | "programsDiffer" // built into several programs, one without the definition's file
    | "linkedOnSome" // a build links the definition's library in some builds only
    | "unreadBeforeDefinition"
    | "macroNameAtDefinition"
    | "definitionSkipped"
    | "definitionInlineOrWeak" // or `(f)`
    | "definedInBranch"
    | "platformFile"; // or a variant's file
